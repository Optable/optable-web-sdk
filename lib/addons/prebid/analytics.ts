/* eslint-disable no-param-reassign */
/* eslint-disable no-console */
import type { WitnessProperties } from "../../edge/witness";
import type OptableSDK from "../../sdk";
import { buildRequest } from "../../core/network";
import { getTrafficSource } from "../../core/traffic-source";
import { generateTargetingKeys } from "../../core/storage-keys";
import { getBidMeta } from "../../core/bid-meta";
import { flagEnabled } from "../../core/flags";

import * as Bowser from "bowser";

declare const SDK_WRAPPER_VERSION: string;

// Competitor EIDs, matched on the tags each vendor leaves in the bid request.
// Publisher wrappers can strip inserter, so each rule also checks matcher or source.
// Same rules as the V1 add-on (lib/addons/prototypes/analytics.js).
const COMPETITOR_EIDS: Record<string, (e: any) => boolean> = {
  liveintent: (e) =>
    e.source === "liveintent.com" || e.uids?.some((u: any) => u.ext?.provider === "liveintent.com") === true,
  intentiq: (e) => e.matcher === "intentiq.com" || e.source === "intentiq.com",
  growthcode: (e) => e.inserter === "growthcode.io" || e.matcher === "growthcode.io" || e.source === "growthcode.io",
  transunion: (e) => e.source === "neustar.biz",
};
const sourcesOf = (eids: any[]): string[] => [...new Set(eids.map((e) => e.source).filter(Boolean))] as string[];

declare global {
  interface Window {
    pbjs?: any;
  }
}

const STATUS = {
  REQUESTED: "REQUESTED",
  RECEIVED: "RECEIVED",
  NO_BID: "NO_BID",
  TIMEOUT: "TIMEOUT",
};

const SESSION_SAMPLE_KEY = "optable:prebid:analytics:sample-number";

interface OptablePrebidAnalyticsConfig {
  debug?: boolean;
  analytics?: boolean;
  bidWinTimeout?: number;
  samplingVolume?: "session" | "event";
  samplingSeed?: string;
  samplingRate?: number;
  samplingRateFn?: () => boolean;
}

interface AuctionItem {
  auctionEnd: unknown | null;
  auctionEndTimeoutId: ReturnType<typeof setTimeout> | null;
  missed: boolean;
  createdAt: Date;
  bidWonEvents: any[];
  timeoutBids: any[];
  sampled: boolean;
  capture: Record<string, number>;
}

class OptablePrebidAnalytics {
  public readonly isInitialized: boolean = false;

  private readonly labelStyle = "color: white; background-color: #9198dc; padding: 2px 4px; border-radius: 2px;";
  private readonly maxAuctionDataSize: number = 50;

  private auctions = new Map<string, AuctionItem>();
  private missedAuctionIds = new Set<string>();
  private pendingTimeoutBids = new Map<string, any[]>();
  private prebidInstance: any;
  private pageConfigSent = false;
  private slotAuctionCounts: Record<string, number> = {};
  private storageBlocked = false;

  /**
   * Create a new OptablePrebidAnalytics instance.
   * @param optableInstance - An initialized Optable SDK instance that exposes a `witness()` method.
   * @param config - Optional configuration for sampling, debug and analytics behavior.
   */
  constructor(
    private readonly optableInstance: OptableSDK,
    private config: OptablePrebidAnalyticsConfig = { samplingRate: 1, samplingVolume: "event", bidWinTimeout: 10_000 }
  ) {
    if (!optableInstance || typeof optableInstance.witness !== "function") {
      throw new Error("OptablePrebidAnalytics requires a valid optable instance with witness() method");
    }

    this.config.debug = config.debug ?? false;
    this.config.bidWinTimeout = config.bidWinTimeout ?? 10_000;
    this.config.samplingRate = config.samplingRate ?? 1;
    this.config.samplingVolume = config.samplingVolume ?? "event";

    if (this.config.samplingVolume === "session") {
      sessionStorage.setItem(SESSION_SAMPLE_KEY, Math.random().toFixed(2));
    } else {
      sessionStorage.removeItem(SESSION_SAMPLE_KEY);
    }

    sessionStorage.optableSessionDepth = (Number(sessionStorage?.optableSessionDepth) || 0) + 1;

    this.isInitialized = true;

    // Store auction data
    this.maxAuctionDataSize = 50;

    document.addEventListener("visibilitychange", this.handleVisibilityChange);

    this.log("OptablePrebidAnalytics initialized");
  }

  private handleVisibilityChange = () => {
    if (document.visibilityState !== "hidden") return;
    if (!this.optableInstance.dcn) return;

    const witnessUrl = buildRequest("/witness", this.optableInstance.dcn).url;

    this.auctions.forEach((auction, auctionId) => {
      if (!auction.auctionEndTimeoutId) return;
      if (!auction.sampled) return;
      clearTimeout(auction.auctionEndTimeoutId);
      this.auctions.delete(auctionId);

      this.toWitness(auction.auctionEnd, auction.bidWonEvents, auction.missed).then((payload) => {
        payload["auctionEndAt"] = auction.createdAt.toISOString();
        payload["bidWonAt"] =
          auction.bidWonEvents.length > 0
            ? new Date(Math.min(...auction.bidWonEvents.map((e: any) => e._receivedAt.getTime()))).toISOString()
            : null;
        payload["optableLoaded"] = !auction.missed;
        Object.assign(payload, auction.capture);

        navigator.sendBeacon(
          witnessUrl,
          new Blob([JSON.stringify({ event: "optable.prebid.auction", properties: payload })], {
            type: "application/json",
          })
        );
      });
    });
  };

  /**
   * Log messages to the console when debugging is enabled.
   * @param args - Values to log.
   * @returns void
   */
  log(...args: unknown[]) {
    if (this.config.debug) {
      console.log("%cOptable%c [OptablePrebidAnalytics]", this.labelStyle, "color: inherit;", ...args);
    }
  }

  /**
   * Determine whether the current event/session should be sampled according to
   * the configured sampling rate, seed or function.
   * @returns true if the event should be sampled and analytics calls may proceed.
   */
  shouldSample(): boolean {
    if (flagEnabled("optableEnableAnalytics")) return true;
    if (this.config.samplingRate! <= 0) return false;
    if (this.config.samplingRate! >= 1) return true;

    if (this.config.samplingRateFn) {
      return this.config.samplingRateFn();
    }

    if (this.config.samplingVolume === "session") {
      const samplingNumber = Number(sessionStorage.getItem(SESSION_SAMPLE_KEY) || "1");
      return samplingNumber < this.config.samplingRate!;
    }

    // Optional: deterministic sampling by seed (e.g., user ID)
    if (this.config.samplingSeed) {
      const hash = [...this.config.samplingSeed].reduce((acc, c) => acc + c.charCodeAt(0), 0);
      const normalized = (hash % 10000) / 10000;
      return normalized < this.config.samplingRate!;
    }

    // Random sampling
    return Math.random() < this.config.samplingRate!;
  }

  /**
   * Send an event to the Witness API when analytics are enabled.
   *
   * Does not sample: `trackAuctionEnd` already decided that once per auction.
   * Sampling again here would make the effective rate rate^2.
   * @param eventName - The name of the event to send (e.g. "optable.prebid.auction").
   * @param properties - An object of event properties to include in the payload.
   * @returns A small result object indicating whether the call was disabled or sent.
   */
  async sendToWitnessAPI(eventName: string, properties: Record<string, any> = {}) {
    if (!this.config.analytics) {
      this.log("Witness API calls disabled - would send:", eventName, properties);
      return { disabled: true, eventName, properties };
    }

    try {
      await this.optableInstance.witness(eventName, properties);
      this.log("Sending to Witness API:", eventName, properties);
    } catch (error) {
      this.log("Error sending to Witness API:", eventName, properties, error);
      throw error;
    }

    return { disabled: false, eventName, properties };
  }

  /**
   * Stamp the split test label from the cached targeting response on each bid
   * as `ortb2Imp.ext.optable.splitTestAssignment`, with the split test's and
   * integration's slugs as `splitTest` and `integration`. These replace a label already
   * on the bid, since the response's variant is the one that served the visitor. Bids are
   * left untouched when the response carries no label.
   * @param event - The raw Prebid auctionEnd event object.
   */
  private stampSplitTestAssignment(event: { bidderRequests?: any[] }): void {
    let cached: ReturnType<OptableSDK["targetingFromCache"]> | undefined;
    try {
      cached = this.optableInstance.targetingFromCache?.();
    } catch {
      return;
    }
    const assignment = cached?.split_test_assignment;
    if (!assignment) return;
    const splitTest = cached?.split_test;
    const integration = cached?.integration;

    (event?.bidderRequests || []).forEach((br: any) => {
      (br.bids || []).forEach((b: any) => {
        b.ortb2Imp = b.ortb2Imp || {};
        b.ortb2Imp.ext = b.ortb2Imp.ext || {};
        b.ortb2Imp.ext.optable = b.ortb2Imp.ext.optable || {};
        b.ortb2Imp.ext.optable.splitTestAssignment = assignment;
        b.ortb2Imp.ext.optable.splitTest = splitTest;
        b.ortb2Imp.ext.optable.integration = integration;
      });
    });
  }

  /**
   * Attach listeners to a Prebid.js instance and process any missed events.
   * This will replay past `auctionEnd` and `bidWon` events and then register live handlers.
   * @param pbjs - The Prebid.js global instance (or equivalent) to hook into.
   * @returns void
   */
  setHooks(pbjs: any) {
    this.log("Processing past events");
    pbjs.getEvents().forEach((event: any) => {
      if (event.eventType === "tcf2Enforcement") {
        this.noteTcfEnforcement(event.args);
      } else if (event.eventType === "auctionInit") {
        this.missedAuctionIds.add(event.args.auctionId);
      } else if (event.eventType === "bidTimeout") {
        (event.args as any[]).forEach((bid: any) => {
          const existing = this.pendingTimeoutBids.get(bid.auctionId) || [];
          existing.push(bid);
          this.pendingTimeoutBids.set(bid.auctionId, existing);
        });
      } else if (event.eventType === "auctionEnd") {
        this.stampSplitTestAssignment(event.args);
        this.missedAuctionIds.delete(event.args.auctionId);
        this.log(`auction ${event.args.auctionId} missed (completed before hook)`);
        try {
          this.trackAuctionEnd(event.args, true);
        } catch (error) {
          this.log("Error processing missed auctionEnd:", error);
        }
      } else if (event.eventType === "bidWon") {
        this.log("bid won missed");
        this.trackBidWon(event.args, true);
      }
    });

    this.log("Hooking into Prebid.js events");
    pbjs.onEvent("tcf2Enforcement", (event: any) => this.noteTcfEnforcement(event));
    pbjs.onEvent("bidTimeout", (timedOutBids: any[]) => {
      this.log("bidTimeout event received", timedOutBids);
      timedOutBids.forEach((bid: any) => {
        const existing = this.pendingTimeoutBids.get(bid.auctionId) || [];
        existing.push(bid);
        this.pendingTimeoutBids.set(bid.auctionId, existing);
      });
    });
    pbjs.onEvent("auctionEnd", (event: any) => {
      this.log("auctionEnd event received");
      this.stampSplitTestAssignment(event);
      const missed = this.missedAuctionIds.has(event.auctionId);
      if (missed) {
        this.missedAuctionIds.delete(event.auctionId);
      }
      try {
        this.trackAuctionEnd(event, missed);
      } catch (error) {
        this.log("Error processing auctionEnd:", error);
      }
    });
    pbjs.onEvent("bidWon", (event: any) => {
      this.log("bidWon event received");
      this.trackBidWon(event);
    });
  }

  /**
   * Hook into Prebid.js by attaching event hooks either immediately or by
   * queueing callbacks when `pbjs.onEvent` is not available yet.
   * @param prebidInstance - Optional Prebid.js instance to use (defaults to `window.pbjs`).
   * @returns true when a hook has been registered, false when Prebid is not present.
   */
  hookIntoPrebid(prebidInstance = window.pbjs) {
    const pbjs = prebidInstance;
    this.prebidInstance = pbjs;

    if (typeof pbjs === "undefined") {
      this.log("Prebid.js not found");
      return false;
    }

    if (typeof pbjs.onEvent !== "function") {
      pbjs.que = pbjs.que || [];
      pbjs.que.push(() => this.setHooks(pbjs));
    } else {
      this.setHooks(pbjs);
    }

    return true;
  }

  /**
   * Process a Prebid `auctionEnd` event: record the raw event and schedule a
   * delayed Witness API call, giving `bidWon` events a window to arrive. The
   * payload is built from the raw event by `toWitness` when that timer fires.
   * @param event - The raw Prebid auctionEnd event object.
   * @param missed - True when the event was previously emitted (missed replay).
   * @returns void
   */
  trackAuctionEnd(event: any, missed: boolean = false) {
    const { auctionId, bidderRequests = [] } = event;
    const timeoutBids = this.pendingTimeoutBids.get(auctionId) || [];
    const sampled = !!this.config.analytics && this.shouldSample();

    this.log(`Processing auction ${auctionId} with ${bidderRequests.length} bidder requests`);

    (window as any).optable = (window as any).optable || {};
    (window as any).optable.pageAuctionsCount = (Number((window as any).optable.pageAuctionsCount) || 0) + 1;

    const createdAt = new Date();
    const auctionEndTimeoutId = setTimeout(async () => {
      const storedAuction = this.auctions.get(auctionId);
      if (!storedAuction) return;
      if (!storedAuction.sampled) {
        this.auctions.delete(auctionId);
        return;
      }
      const effectiveMissed = storedAuction.missed;
      const payload = await this.toWitness(event, storedAuction.bidWonEvents, effectiveMissed);
      payload["auctionEndAt"] = createdAt.toISOString();
      payload["bidWonAt"] =
        storedAuction.bidWonEvents.length > 0
          ? new Date(Math.min(...storedAuction.bidWonEvents.map((e: any) => e._receivedAt.getTime()))).toISOString()
          : null;
      payload["optableLoaded"] = !effectiveMissed;
      Object.assign(payload, storedAuction.capture);
      this.sendToWitnessAPI("optable.prebid.auction", payload);
      this.auctions.delete(auctionId);
    }, this.config.bidWinTimeout);

    // Store the auction data
    this.auctions.set(auctionId, {
      auctionEnd: event,
      createdAt,
      missed,
      auctionEndTimeoutId,
      bidWonEvents: [],
      timeoutBids,
      sampled,
      capture: this.captureAtAuctionEnd(event),
    });
    this.pendingTimeoutBids.delete(auctionId);

    // Clean up old auctions
    this.cleanupOldAuctions();
  }

  /**
   * Accumulate a Prebid `bidWon` event into the matching auction's event list
   * for deferred emission when the auction timeout fires.
   * @param event - The raw Prebid bidWon event object.
   * @param missed - True when the event was previously emitted (missed replay).
   * @returns void
   */
  async trackBidWon(event: any, missed: boolean = false) {
    this.log("bidWon event", { auctionId: event.auctionId, bidderCode: event.bidderCode, missed });

    const auction = this.auctions.get(event.auctionId);
    if (!auction) {
      this.log("Missing 'auctionEnd' event. Skipping.");
      return;
    }

    auction.bidWonEvents.push({ ...event, _receivedAt: new Date() });
    if (missed) {
      auction.missed = true;
    }
  }

  /**
   * Clean up old auctions to prevent memory leaks.
   * Removes the oldest auction when the internal store grows past the configured size.
   * @returns void
   */
  cleanupOldAuctions() {
    const auctionIds = [...this.auctions.keys()];
    if (auctionIds.length > this.maxAuctionDataSize) {
      const oldestAuctionId = auctionIds[0];
      this.auctions.delete(oldestAuctionId);
      this.log(`Cleaned up old auction: ${oldestAuctionId}`);
    }
  }

  /**
   * Clear all stored analytics data (useful for tests).
   * @returns void
   */
  /**
   * Page configuration, sent on the first auction payload of the page only.
   * @returns RTD presence and auction delays, or undefined when Prebid exposes no getConfig.
   */
  pageConfig(): Record<string, unknown> | undefined {
    if (typeof this.prebidInstance?.getConfig !== "function") return undefined;
    try {
      const rtd = this.prebidInstance.getConfig("realTimeData") || {};
      const userSync = this.prebidInstance.getConfig("userSync") || {};
      return {
        optableRTDInstalled: (this.prebidInstance.installedModules || []).includes("optableRtdProvider") ? 1 : 0,
        optableRTDConfigured: (rtd.dataProviders || []).some((p: { name?: string }) => p?.name === "optable") ? 1 : 0,
        rtdDelay: rtd.auctionDelay,
        udDelay: userSync.auctionDelay,
      };
    } catch (e) {
      return undefined;
    }
  }

  /**
   * Troubleshooting fields that depend on page state. Read when the auction ends, because the
   * payload is only built after bidWinTimeout.
   * @param event - The raw Prebid auctionEnd event object.
   * @returns slotSeq, t0, consent and the targeting cache state.
   */
  private captureAtAuctionEnd(event: any): Record<string, number> {
    const { timestamp, bidderRequests = [] } = event;
    const capture: Record<string, number> = {};

    const slotKey =
      bidderRequests.flatMap((br: any) => br.bids ?? []).find((b: any) => b.adUnitCode)?.adUnitCode ||
      event.adUnitCodes?.[0];
    if (slotKey) {
      capture.slotSeq = this.slotAuctionCounts[slotKey] || 0;
      this.slotAuctionCounts[slotKey] = capture.slotSeq + 1;
    }
    const origin = typeof performance !== "undefined" ? performance.timeOrigin : undefined;
    if (typeof timestamp === "number" && origin) capture.t0 = Math.round(timestamp - origin);
    capture.consent = this.consentFlags(bidderRequests[0]);

    return Object.assign(capture, this.cacheState());
  }

  private noteTcfEnforcement(args: any) {
    if (args?.storageBlocked?.length) {
      this.storageBlocked = true;
    }
  }

  /**
   * Consent state at this auction, as a bitmask:
   * 1 GDPR applies, 2 Global Privacy Control, 4 US privacy opt-out,
   * 8 GPP string present, 16 TCF blocked storage for some module on this page.
   */
  private consentFlags(bidderRequest: any): number {
    let flags = 0;
    if (bidderRequest?.gdprConsent?.gdprApplies) flags |= 1;
    if (typeof navigator !== "undefined" && (navigator as any).globalPrivacyControl === true) flags |= 2;
    if (typeof bidderRequest?.uspConsent === "string" && bidderRequest.uspConsent.charAt(2) === "Y") flags |= 4;
    if (bidderRequest?.gppConsent?.gppString) flags |= 8;
    if (this.storageBlocked) flags |= 16;
    return flags;
  }

  /**
   * State of this SDK's targeting cache. cacheAge is seconds since the cache was written, -1 when
   * there is no cache, and absent when the cache predates the write timestamp. idsMs is set when the
   * cache was written during this page view: ms from page start to our IDs landing. Absent without
   * device access consent, like the SDK's own storage reads.
   */
  private cacheState(): Record<string, number> {
    const { dcn } = this.optableInstance;
    if (!dcn?.consent?.deviceAccess) return {};
    try {
      const [key] = generateTargetingKeys(dcn).read;
      if (!localStorage.getItem(key)) return { cacheAge: -1 };
      const ts = Number(localStorage.getItem(`${key}:ts`));
      if (!ts) return {};
      const state: Record<string, number> = { cacheAge: Math.max(0, Math.round((Date.now() - ts) / 1000)) };
      const origin = typeof performance !== "undefined" ? performance.timeOrigin : undefined;
      if (origin && ts >= origin) state.idsMs = Math.round(ts - origin);
      return state;
    } catch (e) {
      return {};
    }
  }

  clearData() {
    this.auctions.clear();
    this.missedAuctionIds.clear();
    this.log("All analytics data cleared");
  }

  /**
   * Convert internal auction state and accumulated bidWon events into a Witness payload.
   * This collects matcher/source metadata, bid counts and optional custom analytics.
   * @param auctionEndEvent - The `auctionEnd` event object from Prebid.js.
   * @param bidWonEvents - Array of `bidWon` events accumulated during the auction window.
   * @param missed - True when the original events were already emitted (replayed).
   * @returns A payload object compatible with the Witness API.
   */
  async toWitness(auctionEndEvent: any, bidWonEvents: any[], missed = false): Promise<Record<string, any>> {
    const { auctionId, bidderRequests = [], bidsReceived = [], noBids = [] } = auctionEndEvent;
    const timeoutBids = this.auctions.get(auctionId)?.timeoutBids || [];

    const oMatchersSet = new Set();
    const oSourcesSet = new Set();
    const lSourcesSet = new Set();
    const iSourcesSet = new Set();
    const gSourcesSet = new Set();
    const tSourcesSet = new Set();
    let adUnitCode: string = "unknown";
    let totalBids = 0;
    let device = null;

    // Process bidder requests
    const requests = bidderRequests.map((br: any) => {
      const { bidderCode, bidderRequestId, bids = [] } = br;
      const domain = br.ortb2.site?.domain ?? "unknown";
      const eids = [...(br.ortb2.user?.ext?.eids ?? []), ...(br.ortb2.user?.eids ?? [])];

      // Optable EIDs
      const optableEIDS = eids.filter((e: { inserter: string }) => e.inserter === "optable.co");
      const optableMatchers = [...new Set(optableEIDS.map((e: any) => e.matcher).filter(Boolean))];
      const optableSources = [...new Set(optableEIDS.map((e: any) => e.source).filter(Boolean))];

      // Competitor EIDs
      const liSources = sourcesOf(eids.filter(COMPETITOR_EIDS.liveintent));
      const iiqSources = sourcesOf(eids.filter(COMPETITOR_EIDS.intentiq));
      const gcSources = sourcesOf(eids.filter(COMPETITOR_EIDS.growthcode));
      const tuSources = sourcesOf(eids.filter(COMPETITOR_EIDS.transunion));

      device = br.ortb2.device;

      return {
        bidderCode,
        bidderRequestId,
        domain,
        optableTargetingDone: optableEIDS.length > 0,
        optableMatchers,
        optableSources,
        hasLiEids: liSources.length > 0,
        liSources,
        iiqSources,
        gcSources,
        tuSources,
        status: STATUS.REQUESTED,
        bids: bids.map(
          (b: {
            bidId: string;
            adUnitCode: string;
            adUnitId: string;
            transactionId: string;
            src: string;
            floorData?: { floorMin: number };
            ortb2Imp?: {
              ext?: { optable?: { splitTestAssignment?: string; splitTest?: string; integration?: string } };
            };
          }) => ({
            bidId: b.bidId,
            bidderRequestId,
            adUnitCode: b.adUnitCode,
            adUnitId: b.adUnitId,
            transactionId: b.transactionId,
            src: b.src,
            floorMin: b.floorData?.floorMin,
            splitTestAssignment: b.ortb2Imp?.ext?.optable?.splitTestAssignment,
            splitTest: b.ortb2Imp?.ext?.optable?.splitTest,
            integration: b.ortb2Imp?.ext?.optable?.integration,
            status: STATUS.REQUESTED,
          })
        ),
      };
    });

    const requestBidIds = new Set<string>(requests.flatMap((r: any) => r.bids.map((b: any) => b.bidId)));
    const bidsReceivedMap = new Map<string, any>();
    const unresolvedBids: any[] = [];
    bidsReceived.forEach((b: any) => {
      if (requestBidIds.has(b.requestId)) bidsReceivedMap.set(b.requestId, b);
      else unresolvedBids.push(b);
    });
    // Prebid Server responses can carry a requestId that matches no client bidId.
    // Fall back to the same bidder and ad unit, first bid still waiting for a response.
    // A Prebid Server seat (e.g. "amx_ay") can differ from the requested bidder ("prebidServer"): attach it to the
    // s2s request for the same ad unit, filling the waiting bid first and adding one bid per further seat.
    let unmatchedBids = 0;
    unresolvedBids.forEach((b: any) => {
      const bidderCode = b.bidderCode || b.bidder;
      const match = requests
        .filter((r: any) => r.bidderCode === bidderCode)
        .flatMap((r: any) => r.bids)
        .find((bid: any) => bid.adUnitCode === b.adUnitCode && !bidsReceivedMap.has(bid.bidId));
      if (match) {
        bidsReceivedMap.set(match.bidId, b);
        return;
      }
      const s2sRequest =
        b.source === "s2s" &&
        requests.find((r: any) => r.bids.some((bid: any) => bid.src === "s2s" && bid.adUnitCode === b.adUnitCode));
      if (!s2sRequest) {
        unmatchedBids += 1;
        return;
      }
      const s2sBids = s2sRequest.bids.filter((bid: any) => bid.src === "s2s" && bid.adUnitCode === b.adUnitCode);
      let target = s2sBids.find((bid: any) => !bidsReceivedMap.has(bid.bidId));
      if (!target) {
        target = { ...s2sBids[0], bidId: `${s2sBids[0].bidId}:${bidderCode}:${s2sRequest.bids.length}` };
        s2sRequest.bids.push(target);
      }
      target.seat = bidderCode;
      bidsReceivedMap.set(target.bidId, b);
    });
    const noBidRequestIds = new Set<string>(noBids.map((nb: any) => nb.bidderRequestId));
    const timedOutRequestIds = new Set<string>(timeoutBids.map((tb: any) => tb.bidderRequestId));

    requests.forEach((request: any) => {
      request.bids.forEach((bid: any) => {
        if (adUnitCode === "unknown" && bid.adUnitCode) adUnitCode = bid.adUnitCode;
        const bidReceived = bidsReceivedMap.get(bid.bidId);
        if (bidReceived) {
          if (bidReceived.cpm != null) totalBids += 1;
          bid.status = STATUS.RECEIVED;
          bid.cpm = bidReceived.cpm;
          bid.size = `${bidReceived.width}x${bidReceived.height}`;
          bid.currency = bidReceived.currency;
          Object.assign(bid, getBidMeta(bidReceived));
          const received = bidReceived.ortb2Imp?.ext?.optable;
          if (received?.splitTestAssignment !== undefined) {
            bid.splitTestAssignment = received.splitTestAssignment;
            bid.splitTest = received.splitTest;
            bid.integration = received.integration;
          }
          if (request.status === STATUS.REQUESTED) request.status = STATUS.RECEIVED;
        }
      });
      if (noBidRequestIds.has(request.bidderRequestId) && request.status === STATUS.REQUESTED) {
        request.status = STATUS.NO_BID;
      }
      if (timedOutRequestIds.has(request.bidderRequestId)) {
        request.status = STATUS.TIMEOUT;
      }
    });

    const analyticsForced = flagEnabled("optableEnableAnalytics");

    const witnessData: WitnessProperties = {
      bidderRequests: requests.map((br: any) => {
        br.optableMatchers.forEach((m: unknown) => oMatchersSet.add(m));
        br.optableSources.forEach((s: unknown) => oSourcesSet.add(s));
        br.liSources.forEach((s: unknown) => lSourcesSet.add(s));
        br.iiqSources.forEach((s: unknown) => iSourcesSet.add(s));
        br.gcSources.forEach((s: unknown) => gSourcesSet.add(s));
        br.tuSources.forEach((s: unknown) => tSourcesSet.add(s));

        return br;
      }),
      auctionId,
      adUnitCode,
      totalRequests: bidderRequests.length,
      totalBids,
      // The flag sends every auction, so reporting the configured rate would
      // have the processor extrapolate a debug session as if it were a sample.
      // Read once so the rate and the tag cannot disagree for one event.
      optableSampling: analyticsForced ? 1 : this.config.samplingRate || 1,
      // Tells debug traffic apart from production. Sent as a '1'/'0' string for
      // the same reason as optableTargetingDone below.
      optableAnalyticsForced: analyticsForced ? "1" : "0",
      // Processor schema declares optableTargetingDone as STRING and checks IN ('1','true').
      // Send '1'/'0' so Spark reads a predictable string regardless of matcher count.
      // A raw count (e.g. 2) coerces to "2" which matches neither branch → status='unknown'.
      optableTargetingDone: oMatchersSet.size > 0 || oSourcesSet.size > 0 ? "1" : "0",
      optableMatchers: Array.from(oMatchersSet),
      optableSources: Array.from(oSourcesSet),
      liveintentEIDs: Array.from(lSourcesSet),
      intentiqEIDs: Array.from(iSourcesSet),
      growthcodeEIDs: Array.from(gSourcesSet),
      transunionEIDs: Array.from(tSourcesSet),
      bidWon: bidWonEvents.map((e) => {
        const { adomain, dealId } = getBidMeta(e);
        return {
          bidderCode: e.bidderCode,
          adUnitCode: e.adUnitCode,
          cpm: e.cpm,
          ...(adomain ? { adomain } : {}),
          ...(dealId ? { dealId } : {}),
        };
      }),
      missed: missed && oSourcesSet.size === 0,
      url: `${window.location.hostname}${window.location.pathname}`,
      ...getTrafficSource(),
      tenant: this.optableInstance?.dcn?.node ?? "unknown",
      // eslint-disable-next-line no-undef
      optableWrapperVersion: SDK_WRAPPER_VERSION || "unknown",
      userAgent: Bowser.parse(window.navigator.userAgent) as unknown as Record<string, any>,
      device,
      prebidjsVersion: this.prebidInstance?.version || "unknown",
      sessionDepth: Number(sessionStorage?.optableSessionDepth) || 1,
      pageAuctionsCount: (window as any).optable?.pageAuctionsCount || 1,
      originSlug: this.optableInstance?.dcn?.site || (window as any).optable?.site || "unknown",
    };
    if (unmatchedBids) witnessData.unmatchedBids = unmatchedBids;

    // Per-bidder delivery as a bitmask over optableSources (bit i = optableSources[i]).
    // Omitted when the bidder received every source, so the usual case adds nothing.
    // Capped at 30 sources so the mask stays a positive 32-bit integer for bitwise reads downstream.
    const auctionSources = witnessData.optableSources as string[];
    const fullMask = auctionSources.length && auctionSources.length <= 30 ? 2 ** auctionSources.length - 1 : 0;
    if (fullMask) {
      (witnessData.bidderRequests as any[]).forEach((br) => {
        const mask = auctionSources.reduce((m, s, i) => (br.optableSources.includes(s) ? m + 2 ** i : m), 0);
        if (mask !== fullMask) br.om = mask;
      });
    }

    // Page configuration, sent once per page. A flag instead of pageAuctionsCount === 1 because
    // payloads are built after bidWinTimeout, when later auctions may already have bumped the count.
    if (!this.pageConfigSent) {
      const page = this.pageConfig();
      if (page) {
        witnessData.page = page;
        this.pageConfigSent = true;
      }
    }

    // Log summary with bid counts
    this.log(
      `Auction ${auctionId} processed: ${bidderRequests.length} requests, ${totalBids} total bids, ${bidsReceived.length} received, ${noBids.length} no-bids, ${timeoutBids.length} timeouts`
    );

    if ((window as any).optable?.customAnalytics) {
      await (window as any).optable.customAnalytics().then((response: any) => {
        this.log(`Adding custom data to payload ${JSON.stringify(response)}`);
        Object.assign(witnessData, response);
      });
    }

    return witnessData;
  }
}

export default OptablePrebidAnalytics;

/**
 * Options for {@link initPrebidAnalytics}.
 */
export interface InitPrebidAnalyticsOptions {
  /**
   * An already-initialized Optable SDK instance. The tenant reported in every
   * payload is read from its config (`sdkInstance.dcn.node`), so no separate
   * `tenant` option is needed.
   */
  sdkInstance: OptableSDK;
  /** The Prebid.js instance to hook into. */
  pbjsInstance: any;
  /**
   * Analytics behavior forwarded to the `OptablePrebidAnalytics` constructor
   * (samplingRate, debug, …).
   */
  analytics?: OptablePrebidAnalyticsConfig;
}

/**
 * Bootstrap Prebid.js analytics for a bundle: construct an
 * `OptablePrebidAnalytics` around a caller-provided SDK instance and hook it
 * into the caller-provided Prebid.js instance.
 *
 * Returns the analytics instance, or `null` when no Prebid.js instance is
 * provided.
 * @param options - See {@link InitPrebidAnalyticsOptions}.
 */
export function initPrebidAnalytics(options: InitPrebidAnalyticsOptions): OptablePrebidAnalytics | null {
  const { sdkInstance, pbjsInstance, analytics: analyticsConfig } = options;

  if (!pbjsInstance) return null;

  const analytics = new OptablePrebidAnalytics(sdkInstance, {
    analytics: true,
    ...analyticsConfig,
  });

  analytics.hookIntoPrebid(pbjsInstance);
  return analytics;
}
