import OptablePrebidAnalytics, { initPrebidAnalytics } from "./analytics";
import type OptableSDK from "../../sdk";
import { SPLIT_TEST_CONTROL } from "../../edge/targeting";
import { generateTargetingKeys } from "../../core/storage-keys";
import { resetFlags } from "../../core/flags";
import { setURL } from "../../test/utils";

// Mock the SDK_WRAPPER_VERSION global
declare global {
  const SDK_WRAPPER_VERSION: string;
}

(global as any).SDK_WRAPPER_VERSION = "1.0.0-test";

describe("OptablePrebidAnalytics", () => {
  let mockOptableInstance: OptableSDK;
  let analytics: OptablePrebidAnalytics;

  beforeEach(() => {
    // Create a mock OptableSDK instance
    mockOptableInstance = {
      witness: jest.fn().mockResolvedValue(undefined),
    } as any;

    setURL("https://example.com/test");
  });

  afterEach(() => {
    if (analytics) {
      document.removeEventListener("visibilitychange", (analytics as any).handleVisibilityChange);
    }
    jest.clearAllMocks();
    sessionStorage.clear();
    resetFlags();
  });

  describe("Class instantiation", () => {
    it("should initialize successfully with valid optable instance", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);

      expect(analytics.isInitialized).toBe(true);
    });

    it("should throw error if optable instance is invalid", () => {
      expect(() => {
        new OptablePrebidAnalytics(null as any);
      }).toThrow("OptablePrebidAnalytics requires a valid optable instance with witness() method");
    });

    it("should throw error if optable instance lacks witness method", () => {
      const invalidInstance = {} as any;

      expect(() => {
        new OptablePrebidAnalytics(invalidInstance);
      }).toThrow("OptablePrebidAnalytics requires a valid optable instance with witness() method");
    });

    it("should set default config values", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);

      expect(analytics["config"].debug).toBe(false);
      expect(analytics["config"].samplingRate).toBe(1);
    });

    it("should accept custom config values", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        debug: true,
        samplingRate: 0.5,
      });

      expect(analytics["config"].debug).toBe(true);
      expect(analytics["config"].samplingRate).toBe(0.5);
    });
  });

  describe("shouldSample", () => {
    it("should return false when samplingRate is 0", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        samplingRate: 0,
      });

      expect(analytics.shouldSample()).toBe(false);
    });

    it("should return false when samplingRate is negative", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        samplingRate: -0.5,
      });

      expect(analytics.shouldSample()).toBe(false);
    });

    it("should return true when samplingRate is 1", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        samplingRate: 1,
      });

      expect(analytics.shouldSample()).toBe(true);
    });

    it("should return true when samplingRate is greater than 1", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        samplingRate: 1.5,
      });

      expect(analytics.shouldSample()).toBe(true);
    });

    it("should use custom samplingRateFn when provided", () => {
      const mockSamplingFn = jest.fn().mockReturnValue(true);
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        samplingRate: 0.5,
        samplingRateFn: mockSamplingFn,
      });

      const result = analytics.shouldSample();

      expect(mockSamplingFn).toHaveBeenCalled();
      expect(result).toBe(true);
    });

    it("should use deterministic sampling with samplingSeed", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        samplingRate: 0.5,
        samplingSeed: "test-seed",
      });

      // Should return consistent result for same seed
      const result1 = analytics.shouldSample();
      const result2 = analytics.shouldSample();

      expect(result1).toBe(result2);
    });

    it("should use random sampling when no seed or function provided", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        samplingRate: 0.5,
      });

      // Mock Math.random to control the result
      const mockRandom = jest.spyOn(Math, "random");
      mockRandom.mockReturnValue(0.3);

      expect(analytics.shouldSample()).toBe(true);

      mockRandom.mockReturnValue(0.7);
      expect(analytics.shouldSample()).toBe(false);

      mockRandom.mockRestore();
    });

    it("should return true when optableEnableAnalytics flag is set, even with samplingRate 0", () => {
      sessionStorage.setItem("optableEnableAnalytics", "1");
      resetFlags();
      analytics = new OptablePrebidAnalytics(mockOptableInstance, { samplingRate: 0 });
      expect(analytics.shouldSample()).toBe(true);
    });

    it("should ignore optableEnableAnalytics=0 and honour samplingRate 0", () => {
      sessionStorage.setItem("optableEnableAnalytics", "0");
      resetFlags();
      analytics = new OptablePrebidAnalytics(mockOptableInstance, { samplingRate: 0 });
      expect(analytics.shouldSample()).toBe(false);
    });

    it("should ignore optableDebug, which only controls logging", () => {
      sessionStorage.setItem("optableDebug", "1");
      resetFlags();
      analytics = new OptablePrebidAnalytics(mockOptableInstance, { samplingRate: 0 });
      expect(analytics.shouldSample()).toBe(false);
    });
  });

  describe("sampling reported in the payload", () => {
    const auctionEndEvent = { auctionId: "auction-sampling" };

    it("should report the configured rate and no tag by default", async () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, { samplingRate: 0.1 });
      const result = await analytics.toWitness(auctionEndEvent, []);
      expect(result.optableSampling).toBe(0.1);
      expect(result.optableAnalyticsForced).toBe("0");
    });

    it("should report a rate of 1 and tag the event when optableEnableAnalytics is set", async () => {
      sessionStorage.setItem("optableEnableAnalytics", "1");
      resetFlags();
      analytics = new OptablePrebidAnalytics(mockOptableInstance, { samplingRate: 0.1 });
      const result = await analytics.toWitness(auctionEndEvent, []);
      // Reporting 0.1 here would have the processor extrapolate a debug session tenfold.
      expect(result.optableSampling).toBe(1);
      expect(result.optableAnalyticsForced).toBe("1");
    });
  });

  describe("toWitness", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    describe("sessionDepth", () => {
      const emptyAuction = { auctionId: "depth-auction", bidderRequests: [] };

      // sessionStorage stringifies on write, so the stored depth reads back as
      // a string while the fallback is a number. Consumers see one field.
      it("is a number whether or not the session has a stored depth", async () => {
        sessionStorage.removeItem("optableSessionDepth");
        const unset = await analytics.toWitness(emptyAuction, []);
        expect(unset.sessionDepth).toBe(1);

        sessionStorage.optableSessionDepth = "4";
        const stored = await analytics.toWitness(emptyAuction, []);
        expect(stored.sessionDepth).toBe(4);
      });
    });

    describe("page config", () => {
      const emptyAuction = { auctionId: "page-auction", bidderRequests: [] };

      it("is sent on the first payload of the page only", async () => {
        (analytics as any).prebidInstance = {
          installedModules: ["rtdModule", "optableRtdProvider"],
          getConfig: (k: string) =>
            (
              ({
                realTimeData: { auctionDelay: 150, dataProviders: [{ name: "other" }, { name: "optable" }] },
                userSync: { auctionDelay: 250 },
              }) as Record<string, unknown>
            )[k],
        };

        const first = await analytics.toWitness(emptyAuction, []);
        expect(first.page).toEqual({ optableRTDInstalled: 1, optableRTDConfigured: 1, rtdDelay: 150, udDelay: 250 });

        const second = await analytics.toWitness(emptyAuction, []);
        expect(second.page).toBeUndefined();
      });

      it("reports the RTD module installed but not configured", async () => {
        (analytics as any).prebidInstance = {
          installedModules: ["optableRtdProvider"],
          getConfig: () => undefined,
        };

        const result = await analytics.toWitness(emptyAuction, []);
        expect(result.page).toMatchObject({ optableRTDInstalled: 1, optableRTDConfigured: 0 });
      });

      it("reports the RTD module not installed when installedModules is missing", async () => {
        (analytics as any).prebidInstance = {
          getConfig: (k: string) => (k === "realTimeData" ? { dataProviders: [{ name: "optable" }] } : undefined),
        };

        const result = await analytics.toWitness(emptyAuction, []);
        expect(result.page).toMatchObject({ optableRTDInstalled: 0, optableRTDConfigured: 1 });
      });

      it("is omitted, and retried on the next payload, when Prebid exposes no getConfig", async () => {
        (analytics as any).prebidInstance = {};
        const first = await analytics.toWitness(emptyAuction, []);
        expect(first.page).toBeUndefined();

        (analytics as any).prebidInstance = { getConfig: () => undefined };
        const second = await analytics.toWitness(emptyAuction, []);
        expect(second.page).toEqual({
          optableRTDInstalled: 0,
          optableRTDConfigured: 0,
          rtdDelay: undefined,
          udDelay: undefined,
        });
      });
    });

    it("should transform auction and bid won events to witness format", async () => {
      const auctionEndEvent = {
        auctionId: "auction-123",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1" }],
              },
            },
            bids: [
              {
                bidId: "bid-1",
                adUnitCode: "ad-unit-1",
                adUnitId: "ad-id-1",
                transactionId: "trans-1",
                src: "client",
                floorData: { floorMin: 0.5 },
              },
            ],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const bidWonEvent = {
        bidderCode: "bidder1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      const result = await analytics.toWitness(auctionEndEvent, [bidWonEvent]);

      expect(result).toMatchObject({
        auctionId: "auction-123",
        adUnitCode: "ad-unit-1",
        totalRequests: 1,
        optableMatchers: ["matcher1"],
        optableSources: ["source1"],
        url: "example.com/test",
        optableWrapperVersion: "1.0.0-test",
        missed: false,
      });

      expect(result.bidWon).toHaveLength(1);
      expect(result.bidWon[0]).toMatchObject({
        bidderCode: "bidder1",
        adUnitCode: "ad-unit-1",
      });

      expect(result.bidderRequests).toHaveLength(1);
      expect(result.bidderRequests[0]).toMatchObject({
        bidderCode: "bidder1",
        bids: [
          {
            floorMin: 0.5,
            bidId: "bid-1",
          },
        ],
      });
    });

    it("should handle events with no optable EIDs", async () => {
      const auctionEndEvent = {
        auctionId: "auction-456",
        bidderRequests: [
          {
            bidderCode: "bidder2",
            bidderRequestId: "req-2",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const bidWonEvent = {
        bidderCode: "bidder2",
        adUnitCode: "ad-unit-2",
        cpm: 2.0,
      };

      const result = await analytics.toWitness(auctionEndEvent, [bidWonEvent]);

      expect(result.optableMatchers).toEqual([]);
      expect(result.optableSources).toEqual([]);
    });

    it("optableTargetingDone: '1' when a single Optable matcher is present", async () => {
      const result = await analytics.toWitness(
        {
          auctionId: "auction-targeting-one-matcher",
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: { eids: [{ inserter: "optable.co", matcher: "uid2", source: "uid2.com" }] },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        },
        []
      );

      expect(result.optableTargetingDone).toBe("1");
    });

    it("optableTargetingDone: '1' when two Optable matchers are present (uid2 + id5)", async () => {
      // Regression: previously sent `oMatchersSet.size` (the number 2) which Spark
      // coerced to "2" — matching neither IN ('1','true') nor IN ('0','false') →
      // processor classified every such auction as status='unknown' instead of 'enriched'.
      const result = await analytics.toWitness(
        {
          auctionId: "auction-targeting-two-matchers",
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: {
                  eids: [
                    { inserter: "optable.co", matcher: "uid2", source: "uid2.com" },
                    { inserter: "optable.co", matcher: "id5", source: "id5-sync.com" },
                  ],
                },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        },
        []
      );

      expect(result.optableTargetingDone).toBe("1");
      expect(result.optableMatchers).toEqual(["uid2", "id5"]);
    });

    it("optableTargetingDone: '0' when no Optable EIDs are present", async () => {
      const result = await analytics.toWitness(
        {
          auctionId: "auction-targeting-no-eids",
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: { eids: [] },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        },
        []
      );

      expect(result.optableTargetingDone).toBe("0");
    });

    it("optableTargetingDone: '1' when Optable sources are present but no named matcher", async () => {
      const result = await analytics.toWitness(
        {
          auctionId: "auction-targeting-source-only",
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: { eids: [{ inserter: "optable.co", source: "liveramp.com" }] },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        },
        []
      );

      expect(result.optableTargetingDone).toBe("1");
    });

    const liveintentAuction = (bidderRequests: any[]) => ({
      auctionId: "auction-liveintent",
      bidderRequests: bidderRequests.map((user, i) => ({
        bidderCode: `bidder${i + 1}`,
        bidderRequestId: `req-${i + 1}`,
        ortb2: { site: { domain: "example.com" }, user },
        bids: [],
      })),
      bidsReceived: [],
      noBids: [],
      timeoutBids: [],
    });

    it("reports LiveIntent EIDs per bidder and at the top level", async () => {
      const result = await analytics.toWitness(
        liveintentAuction([
          {
            eids: [
              { source: "uidapi.com", uids: [{ id: "a", ext: { provider: "liveintent.com" } }] },
              { source: "openx.net", uids: [{ id: "b", ext: { provider: "liveintent.com" } }] },
            ],
          },
          { eids: [{ source: "uidapi.com", uids: [{ id: "a", ext: { provider: "liveintent.com" } }] }] },
        ]),
        []
      );

      expect(result.bidderRequests[0]).toMatchObject({ hasLiEids: true, liSources: ["uidapi.com", "openx.net"] });
      expect(result.bidderRequests[1]).toMatchObject({ hasLiEids: true, liSources: ["uidapi.com"] });
      expect(result.liveintentEIDs).toEqual(["uidapi.com", "openx.net"]);
    });

    it("reports no LiveIntent EIDs when none carry the LiveIntent provider", async () => {
      const result = await analytics.toWitness(
        liveintentAuction([
          { eids: [{ source: "adsrvr.org", uids: [{ id: "a", ext: { provider: "example.com" } }] }] },
          {},
        ]),
        []
      );

      expect(result.bidderRequests[0]).toMatchObject({ hasLiEids: false, liSources: [] });
      expect(result.bidderRequests[1]).toMatchObject({ hasLiEids: false, liSources: [] });
      expect(result.liveintentEIDs).toEqual([]);
    });

    it("reports LiveIntent and Optable EIDs side by side", async () => {
      const result = await analytics.toWitness(
        liveintentAuction([
          {
            ext: { eids: [{ source: "uidapi.com", uids: [{ id: "li", ext: { provider: "liveintent.com" } }] }] },
            eids: [
              { inserter: "optable.co", matcher: "uid2", source: "uidapi.com", uids: [{ id: "o" }] },
              { inserter: "optable.co", matcher: "id5", source: "id5-sync.com", uids: [{ id: "o2" }] },
            ],
          },
        ]),
        []
      );

      expect(result.bidderRequests[0]).toMatchObject({
        optableSources: ["uidapi.com", "id5-sync.com"],
        hasLiEids: true,
        liSources: ["uidapi.com"],
      });
      expect(result.optableSources).toEqual(["uidapi.com", "id5-sync.com"]);
      expect(result.liveintentEIDs).toEqual(["uidapi.com"]);
    });

    it("catches LiveIntent's main ID by source when it carries no ext.provider", async () => {
      const result = await analytics.toWitness(
        liveintentAuction([{ eids: [{ source: "liveintent.com", uids: [{ id: "li" }] }] }]),
        []
      );

      expect(result.bidderRequests[0]).toMatchObject({ hasLiEids: true, liSources: ["liveintent.com"] });
      expect(result.liveintentEIDs).toEqual(["liveintent.com"]);
    });

    it("reports IntentIQ, GrowthCode and TransUnion EIDs per bidder and at the top level", async () => {
      const result = await analytics.toWitness(
        liveintentAuction([
          {
            eids: [
              { inserter: "freestar.com", matcher: "intentiq.com", source: "adsrvr.org", uids: [{ id: "a" }] },
              { source: "intentiq.com", uids: [{ id: "b" }] },
              { inserter: "growthcode.io", source: "acxiom.com", uids: [{ id: "c" }] },
              { source: "neustar.biz", uids: [{ id: "d" }] },
            ],
          },
          {
            eids: [
              { matcher: "growthcode.io", source: "id5-sync.com", uids: [{ id: "e" }] },
              { source: "growthcode.io", uids: [{ id: "f" }] },
            ],
          },
        ]),
        []
      );

      expect(result.bidderRequests[0]).toMatchObject({
        iiqSources: ["adsrvr.org", "intentiq.com"],
        gcSources: ["acxiom.com"],
        tuSources: ["neustar.biz"],
        hasLiEids: false,
      });
      expect(result.bidderRequests[1]).toMatchObject({
        iiqSources: [],
        gcSources: ["id5-sync.com", "growthcode.io"],
        tuSources: [],
      });
      expect(result.intentiqEIDs).toEqual(["adsrvr.org", "intentiq.com"]);
      expect(result.growthcodeEIDs).toEqual(["acxiom.com", "id5-sync.com", "growthcode.io"]);
      expect(result.transunionEIDs).toEqual(["neustar.biz"]);
    });

    it("does not count Optable's own EIDs as a competitor's", async () => {
      const result = await analytics.toWitness(
        liveintentAuction([
          { eids: [{ inserter: "optable.co", matcher: "uid2", source: "uidapi.com", uids: [{ id: "o" }] }] },
        ]),
        []
      );

      expect(result.liveintentEIDs).toEqual([]);
      expect(result.intentiqEIDs).toEqual([]);
      expect(result.growthcodeEIDs).toEqual([]);
      expect(result.transunionEIDs).toEqual([]);
    });

    it("keeps an Optable EID when a later non-Optable EID shares its source", async () => {
      const result = await analytics.toWitness(
        {
          auctionId: "auction-shared-source",
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: {
                  ext: { eids: [{ inserter: "optable.co", matcher: "uid2", source: "uidapi.com" }] },
                  eids: [{ source: "uidapi.com", uids: [{ id: "li", ext: { provider: "liveintent.com" } }] }],
                },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        },
        []
      );

      expect(result.bidderRequests[0]).toMatchObject({
        optableTargetingDone: true,
        optableMatchers: ["uid2"],
        optableSources: ["uidapi.com"],
      });
      expect(result.optableMatchers).toEqual(["uid2"]);
      expect(result.optableSources).toEqual(["uidapi.com"]);
      expect(result.optableTargetingDone).toBe("1");
    });
  });

  describe("trackAuctionEnd", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    it("should store auction data", async () => {
      const event = {
        auctionId: "auction-789",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-789");
      expect(storedAuction).toBeDefined();
      expect(storedAuction?.auctionEnd).toBe(event);
      expect(storedAuction?.missed).toBe(false);
      expect(storedAuction?.bidWonEvents).toEqual([]);
    });

    it("should mark auction as missed when specified", async () => {
      const event = {
        auctionId: "auction-missed",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(event, true);

      const storedAuction = analytics["auctions"].get("auction-missed");
      expect(storedAuction?.missed).toBe(true);
    });
  });

  describe("trackBidWon", () => {
    beforeEach(() => {
      jest.useFakeTimers();
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        analytics: true,
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it("should skip if auction data is missing", async () => {
      const event = {
        auctionId: "non-existent-auction",
        bidderCode: "bidder1",
        requestId: "bid-1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      await analytics.trackBidWon(event);
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).not.toHaveBeenCalled();
    });

    it("should send witness event when auction data exists", async () => {
      const auctionEndEvent = {
        auctionId: "auction-complete",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const bidWonEvent = {
        auctionId: "auction-complete",
        bidderCode: "bidder1",
        requestId: "bid-1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      await analytics.trackAuctionEnd(auctionEndEvent);
      await analytics.trackBidWon(bidWonEvent);
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).toHaveBeenCalledWith(
        "optable.prebid.auction",
        expect.objectContaining({
          auctionId: "auction-complete",
          missed: false,
          bidWon: [expect.objectContaining({ adUnitCode: "ad-unit-1", bidderCode: "bidder1" })],
        })
      );
    });

    it("should mark bid won as missed when specified", async () => {
      const auctionEndEvent = {
        auctionId: "auction-missed-bid",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const bidWonEvent = {
        auctionId: "auction-missed-bid",
        bidderCode: "bidder1",
        requestId: "bid-1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      await analytics.trackAuctionEnd(auctionEndEvent);
      await analytics.trackBidWon(bidWonEvent, true);
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).toHaveBeenCalledWith(
        "optable.prebid.auction",
        expect.objectContaining({
          missed: true,
          optableLoaded: false,
        })
      );
    });

    it("should report not missed but not loaded when a replayed auction carries Optable sources", async () => {
      const auctionEndEvent = {
        auctionId: "auction-replayed-cache-read",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(auctionEndEvent, true);
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).toHaveBeenCalledWith(
        "optable.prebid.auction",
        expect.objectContaining({
          missed: false,
          optableLoaded: false,
        })
      );
    });

    it("should accumulate multiple bidWon events and emit one witness with an array", async () => {
      const auctionId = "auction-multi-unit";
      const auctionEndEvent = {
        auctionId,
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "appnexus",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: { eids: [] },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(auctionEndEvent);
      await analytics.trackBidWon({ auctionId, bidderCode: "appnexus", adUnitCode: "div-test-1", cpm: 5.0 });
      await analytics.trackBidWon({ auctionId, bidderCode: "appnexus", adUnitCode: "div-test-2", cpm: 5.0 });
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).toHaveBeenCalledTimes(1);
      const [, properties] = (mockOptableInstance.witness as jest.Mock).mock.calls[0];
      expect(properties.bidWon).toHaveLength(2);
      expect(properties.bidWon).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ adUnitCode: "div-test-1" }),
          expect.objectContaining({ adUnitCode: "div-test-2" }),
        ])
      );
    });

    it("should emit bidWon:[] and bidWonAt:null when no bidWon events arrive", async () => {
      const auctionEndEvent = {
        auctionId: "auction-no-bidwon",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: { eids: [] },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(auctionEndEvent);
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).toHaveBeenCalledWith(
        "optable.prebid.auction",
        expect.objectContaining({ bidWon: [], bidWonAt: null })
      );
    });

    it("should delete the auction from the map after the timeout fires", async () => {
      const auctionId = "auction-cleanup";
      const auctionEndEvent = {
        auctionId,
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: { eids: [] },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(auctionEndEvent);
      expect(analytics["auctions"].has(auctionId)).toBe(true);
      await jest.runAllTimersAsync();
      expect(analytics["auctions"].has(auctionId)).toBe(false);
    });
  });

  describe("troubleshooting fields", () => {
    const bidderRequest = (bidderCode: string, sources: string[], extra: Record<string, unknown> = {}) => ({
      bidderCode,
      bidderRequestId: `br-${bidderCode}`,
      ortb2: {
        site: { domain: "example.com" },
        user: { eids: sources.map((source) => ({ source, inserter: "optable.co", matcher: "m" })) },
      },
      bids: [{ bidId: `bid-${bidderCode}`, adUnitCode: "slot-1" }],
      ...extra,
    });
    let seq = 0;
    const captureOf = (event: Record<string, unknown>) => {
      const auctionId = `auction-capture-${(seq += 1)}`;
      analytics.trackAuctionEnd({ auctionId, ...event });
      return analytics["auctions"].get(auctionId).capture;
    };

    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ["performance"] });
      localStorage.clear();
      analytics = new OptablePrebidAnalytics(mockOptableInstance, { analytics: true });
    });

    afterEach(() => {
      jest.useRealTimers();
      delete (navigator as any).globalPrivacyControl;
    });

    it("counts earlier auctions of the same ad unit on the page in slotSeq", () => {
      const event = { bidderRequests: [bidderRequest("a", [])] };
      expect(captureOf(event).slotSeq).toBe(0);
      expect(captureOf(event).slotSeq).toBe(1);
      expect(captureOf({ adUnitCodes: ["slot-2"] }).slotSeq).toBe(0);
    });

    it("reports t0 as the auction start relative to page start", () => {
      const capture = captureOf({ timestamp: performance.timeOrigin + 1234, bidderRequests: [] });
      expect(capture.t0).toBe(1234);
    });

    it("encodes GDPR, GPC, US privacy opt-out, GPP and TCF-blocked storage in consent", () => {
      Object.defineProperty(navigator, "globalPrivacyControl", { value: true, configurable: true });
      analytics.setHooks({
        onEvent: jest.fn(),
        getEvents: () => [{ eventType: "tcf2Enforcement", args: { storageBlocked: ["someModule"] } }],
      });

      const capture = captureOf({
        bidderRequests: [
          bidderRequest("a", [], {
            gdprConsent: { gdprApplies: true },
            uspConsent: "1YYN",
            gppConsent: { gppString: "DBABM~" },
          }),
        ],
      });

      expect(capture.consent).toBe(1 | 2 | 4 | 8 | 16);
    });

    it("reports consent 0 when nothing applies", () => {
      expect(captureOf({ bidderRequests: [bidderRequest("a", [], { uspConsent: "1YNN" })] }).consent).toBe(0);
    });

    it("reads the SDK's own targeting cache for cacheAge", () => {
      const dcn = { host: "dcn.example.com", node: "node1", consent: { deviceAccess: true } } as any;
      analytics = new OptablePrebidAnalytics({ ...mockOptableInstance, dcn } as any, { analytics: true });
      const [key] = generateTargetingKeys(dcn).read;

      expect(captureOf({ bidderRequests: [] }).cacheAge).toBe(-1);

      localStorage.setItem(key, "{}");
      expect(captureOf({ bidderRequests: [] }).cacheAge).toBeUndefined();

      localStorage.setItem(`${key}:ts`, String(Date.now() - 5000));
      expect(captureOf({ bidderRequests: [] }).cacheAge).toBe(5);

      dcn.consent.deviceAccess = false;
      expect(captureOf({ bidderRequests: [] }).cacheAge).toBeUndefined();
    });

    it("sends the values captured at auction end, not at send time", async () => {
      analytics.trackAuctionEnd({ auctionId: "auction-first", bidderRequests: [bidderRequest("a", [])] });
      analytics.trackAuctionEnd({ auctionId: "auction-second", bidderRequests: [bidderRequest("a", [])] });
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).toHaveBeenCalledWith(
        "optable.prebid.auction",
        expect.objectContaining({ auctionId: "auction-first", slotSeq: 0, consent: 0 })
      );
      expect(mockOptableInstance.witness).toHaveBeenCalledWith(
        "optable.prebid.auction",
        expect.objectContaining({ auctionId: "auction-second", slotSeq: 1 })
      );
    });

    it("omits om when every bidder received every Optable source", async () => {
      const result = await analytics.toWitness(
        {
          auctionId: "auction-om-full",
          bidderRequests: [
            bidderRequest("a", ["uidapi.com", "criteo.com"]),
            bidderRequest("b", ["uidapi.com", "criteo.com"]),
          ],
        },
        []
      );

      (result.bidderRequests as any[]).forEach((br) => expect(br.om).toBeUndefined());
    });

    it("sends om as a bitmask over optableSources when a bidder missed some", async () => {
      const result = await analytics.toWitness(
        {
          auctionId: "auction-om-partial",
          bidderRequests: [
            bidderRequest("a", ["uidapi.com", "criteo.com"]),
            bidderRequest("b", ["criteo.com"]),
            bidderRequest("c", []),
          ],
        },
        []
      );

      const byCode = Object.fromEntries((result.bidderRequests as any[]).map((br) => [br.bidderCode, br]));
      expect(result.optableSources).toEqual(["uidapi.com", "criteo.com"]);
      expect(byCode.a.om).toBeUndefined();
      expect(byCode.b.om).toBe(2);
      expect(byCode.c.om).toBe(0);
    });
  });

  describe("log", () => {
    it("should not log when debug is false", () => {
      const consoleSpy = jest.spyOn(console, "log");
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        debug: false,
      });

      analytics.log("test message", { data: "value" });

      expect(consoleSpy).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it("should log when debug is true", () => {
      const consoleSpy = jest.spyOn(console, "log");
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        debug: true,
      });

      analytics.log("test message", { data: "value" });

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.any(String),
        "test message",
        { data: "value" }
      );
      consoleSpy.mockRestore();
    });
  });

  describe("sendToWitnessAPI", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        analytics: true,
        samplingRate: 1,
      });
    });

    it("should not send when analytics is disabled", async () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        analytics: false,
      });

      const result = await analytics.sendToWitnessAPI("test.event", { prop: "value" });

      expect(result).toEqual({
        disabled: true,
        eventName: "test.event",
        properties: { prop: "value" },
      });
      expect(mockOptableInstance.witness).not.toHaveBeenCalled();
    });

    it("should not sample - trackAuctionEnd already decided", async () => {
      // Sampling here as well would make the effective rate rate^2.
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        analytics: true,
        samplingRate: 0,
      });

      const result = await analytics.sendToWitnessAPI("test.event", { prop: "value" });

      expect(result).toEqual({
        disabled: false,
        eventName: "test.event",
        properties: { prop: "value" },
      });
      expect(mockOptableInstance.witness).toHaveBeenCalledWith("test.event", { prop: "value" });
    });

    it("should send to witness API when enabled and sampled", async () => {
      const result = await analytics.sendToWitnessAPI("test.event", { prop: "value" });

      expect(result).toEqual({
        disabled: false,
        eventName: "test.event",
        properties: { prop: "value" },
      });
      expect(mockOptableInstance.witness).toHaveBeenCalledWith("test.event", { prop: "value" });
    });

    it("should draw once per auction at a fractional rate", async () => {
      // Regression: the rate was applied at trackAuctionEnd and again on send,
      // so 0.1 behaved as 0.01. The second draw here fails the rate - if it
      // still gated, the auction would never reach witness.
      const randomSpy = jest.spyOn(Math, "random").mockReturnValueOnce(0.3).mockReturnValue(0.9);
      jest.useFakeTimers();

      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        analytics: true,
        samplingRate: 0.5,
      });

      await analytics.trackAuctionEnd({
        auctionId: "auction-fractional",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      });
      await jest.runAllTimersAsync();

      expect(mockOptableInstance.witness).toHaveBeenCalledTimes(1);
      expect(randomSpy).toHaveBeenCalledTimes(1);

      jest.useRealTimers();
      randomSpy.mockRestore();
    });

    it("should handle errors from witness API", async () => {
      const error = new Error("Witness API error");
      mockOptableInstance.witness = jest.fn().mockRejectedValue(error);

      await expect(analytics.sendToWitnessAPI("test.event", { prop: "value" })).rejects.toThrow("Witness API error");
    });
  });

  describe("cleanupOldAuctions", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    it("should remove oldest auction when size exceeds maxAuctionDataSize", async () => {
      // Add 51 auctions (max is 50)
      for (let i = 0; i < 51; i++) {
        const event = {
          auctionId: `auction-${i}`,
          timeout: 3000,
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: {
                  eids: [],
                },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        };
        await analytics.trackAuctionEnd(event);
      }

      // First auction should be removed
      expect(analytics["auctions"].has("auction-0")).toBe(false);
      // Last auction should still exist
      expect(analytics["auctions"].has("auction-50")).toBe(true);
      // Size should be at max
      expect(analytics["auctions"].size).toBe(50);
    });
  });

  describe("clearData", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    it("should clear all auction data", async () => {
      // Add some auctions
      const event = {
        auctionId: "auction-test",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };
      await analytics.trackAuctionEnd(event);

      expect(analytics["auctions"].size).toBe(1);

      analytics.clearData();

      expect(analytics["auctions"].size).toBe(0);
    });

    it("should clear missedAuctionIds", () => {
      // Add some missed auction IDs
      analytics["missedAuctionIds"].add("auction-1");
      analytics["missedAuctionIds"].add("auction-2");

      expect(analytics["missedAuctionIds"].size).toBe(2);

      analytics.clearData();

      expect(analytics["missedAuctionIds"].size).toBe(0);
    });
  });

  describe("split test stamping", () => {
    const auctionEnd = (bids: any[]) => ({ auctionId: "a1", bidderRequests: [{ bidderCode: "b", ortb2: {}, bids }] });
    const withCache = (cached: any) =>
      new OptablePrebidAnalytics({ ...mockOptableInstance, targetingFromCache: () => cached } as any);
    const auctionEndHandler = (pbjs: any) =>
      pbjs.onEvent.mock.calls.find(([name]: [string]) => name === "auctionEnd")[1];

    it.each([SPLIT_TEST_CONTROL, "production", "production2"])("stamps label %s and the slugs on each bid", (label) => {
      analytics = withCache({ split_test_assignment: label, split_test: "st", integration: "int" });
      jest.spyOn(analytics, "trackAuctionEnd").mockImplementation(() => {});
      const pbjs = { onEvent: jest.fn(), getEvents: () => [] };
      analytics.setHooks(pbjs);

      const event = auctionEnd([{ bidId: "1" }, { bidId: "2" }]);
      auctionEndHandler(pbjs)(event);

      event.bidderRequests[0].bids.forEach((b: any) => {
        expect(b.ortb2Imp.ext.optable).toEqual({ splitTestAssignment: label, splitTest: "st", integration: "int" });
      });
    });

    it("stamps missed auctions replayed from getEvents", () => {
      analytics = withCache({ split_test_assignment: "production", split_test: "st", integration: "int" });
      jest.spyOn(analytics, "trackAuctionEnd").mockImplementation(() => {});
      const event = auctionEnd([{ bidId: "1" }]);
      analytics.setHooks({ onEvent: jest.fn(), getEvents: () => [{ eventType: "auctionEnd", args: event }] });

      expect((event.bidderRequests[0].bids[0] as any).ortb2Imp.ext.optable.splitTestAssignment).toBe("production");
    });

    it("replaces a label already on the bid, along with the slugs", () => {
      analytics = withCache({ split_test_assignment: "production", split_test: "st", integration: "int" });
      jest.spyOn(analytics, "trackAuctionEnd").mockImplementation(() => {});
      const pbjs = { onEvent: jest.fn(), getEvents: () => [] };
      analytics.setHooks(pbjs);

      const event = auctionEnd([
        { bidId: "1", ortb2Imp: { ext: { optable: { splitTestAssignment: SPLIT_TEST_CONTROL } } } },
      ]);
      auctionEndHandler(pbjs)(event);

      expect(event.bidderRequests[0].bids[0].ortb2Imp.ext.optable).toEqual({
        splitTestAssignment: "production",
        splitTest: "st",
        integration: "int",
      });
    });

    it("keeps a label already on the bid when the response has none", () => {
      analytics = withCache({});
      jest.spyOn(analytics, "trackAuctionEnd").mockImplementation(() => {});
      const pbjs = { onEvent: jest.fn(), getEvents: () => [] };
      analytics.setHooks(pbjs);

      const event = auctionEnd([{ bidId: "1", ortb2Imp: { ext: { optable: { splitTestAssignment: "production" } } } }]);
      auctionEndHandler(pbjs)(event);

      expect(event.bidderRequests[0].bids[0].ortb2Imp.ext.optable).toEqual({ splitTestAssignment: "production" });
    });

    it.each([null, {}])("stamps nothing when the cache is %p", (cached) => {
      analytics = withCache(cached);
      jest.spyOn(analytics, "trackAuctionEnd").mockImplementation(() => {});
      const pbjs = { onEvent: jest.fn(), getEvents: () => [] };
      analytics.setHooks(pbjs);

      const event = auctionEnd([{ bidId: "1" }]);
      auctionEndHandler(pbjs)(event);

      expect((event.bidderRequests[0].bids[0] as any).ortb2Imp).toBeUndefined();
    });

    it("sends the label and slugs on bids[]", async () => {
      analytics = withCache({ split_test_assignment: "production2", split_test: "st", integration: "int" });
      const pbjs = { onEvent: jest.fn(), getEvents: () => [] };
      jest.spyOn(analytics, "trackAuctionEnd").mockImplementation(() => {});
      analytics.setHooks(pbjs);

      const event: any = {
        ...auctionEnd([{ bidId: "1", adUnitCode: "ad1" }]),
        bidsReceived: [],
        noBids: [],
      };
      auctionEndHandler(pbjs)(event);
      const payload = await analytics.toWitness(event, []);

      expect(payload.bidderRequests[0].bids[0]).toMatchObject({
        splitTestAssignment: "production2",
        splitTest: "st",
        integration: "int",
      });
    });
  });

  describe("hookIntoPrebid", () => {
    it("should return false when pbjs is undefined", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);

      const result = analytics.hookIntoPrebid(undefined);

      expect(result).toBe(false);
    });

    it("should hook into prebid when onEvent is available", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
      const mockPbjs = {
        onEvent: jest.fn(),
        getEvents: jest.fn().mockReturnValue([]),
      };

      const result = analytics.hookIntoPrebid(mockPbjs as any);

      expect(result).toBe(true);
      expect(mockPbjs.onEvent).toHaveBeenCalledTimes(4);
      expect(mockPbjs.onEvent).toHaveBeenCalledWith("tcf2Enforcement", expect.any(Function));
      expect(mockPbjs.onEvent).toHaveBeenCalledWith("bidTimeout", expect.any(Function));
      expect(mockPbjs.onEvent).toHaveBeenCalledWith("auctionEnd", expect.any(Function));
      expect(mockPbjs.onEvent).toHaveBeenCalledWith("bidWon", expect.any(Function));
    });

    it("should queue hooks when onEvent is not available", () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
      const mockPbjs = {
        que: [],
      };

      const result = analytics.hookIntoPrebid(mockPbjs as any);

      expect(result).toBe(true);
      expect(mockPbjs.que).toHaveLength(1);
    });
  });

  describe("trackAuctionEnd - advanced scenarios", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    it("should handle bidsReceived and update bid status", async () => {
      const event = {
        auctionId: "auction-with-bids",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [
              {
                bidId: "bid-1",
                adUnitCode: "ad-unit-1",
                adUnitId: "ad-id-1",
                transactionId: "trans-1",
                src: "client",
              },
            ],
          },
        ],
        bidsReceived: [
          {
            requestId: "bid-1",
            cpm: 1.5,
            width: 300,
            height: 250,
            currency: "USD",
            adUnitCode: "ad-unit-1",
          },
        ],
        noBids: [],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-with-bids");
      expect(storedAuction).toBeDefined();

      const payload = await analytics.toWitness(storedAuction!.auctionEnd, []);
      const bid = payload.bidderRequests[0].bids[0];
      expect(bid.status).toBe("RECEIVED");
      expect(bid.cpm).toBe(1.5);
      expect(bid.size).toBe("300x250");
      expect(bid.currency).toBe("USD");
      expect(payload.bidderRequests[0].status).toBe("RECEIVED");
    });

    it("reports advertiser domains, deal and buyer ids on received and won bids", async () => {
      const event = {
        auctionId: "auction-bid-meta",
        bidderRequests: [
          {
            bidderCode: "pubmatic",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
            bids: [
              { bidId: "bid-1", adUnitCode: "ad-unit-1" },
              { bidId: "bid-2", adUnitCode: "ad-unit-2" },
            ],
          },
        ],
        bidsReceived: [
          {
            requestId: "bid-1",
            cpm: 1.5,
            width: 300,
            height: 600,
            currency: "USD",
            adUnitCode: "ad-unit-1",
            dealId: "DEAL-1",
            meta: { advertiserDomains: ["Brand.example"], networkId: 1234, buyerId: "5678" },
          },
          { requestId: "bid-2", cpm: 0.4, width: 300, height: 250, currency: "USD", adUnitCode: "ad-unit-2" },
        ],
        noBids: [],
      };

      await analytics.trackAuctionEnd(event);
      const stored = analytics["auctions"].get("auction-bid-meta");
      const won = [
        {
          bidderCode: "pubmatic",
          adUnitCode: "ad-unit-1",
          cpm: 1.5,
          dealId: "DEAL-1",
          meta: { advertiserDomains: ["Brand.example"] },
        },
      ];
      const payload = await analytics.toWitness(stored!.auctionEnd, won);

      const [withMeta, withoutMeta] = payload.bidderRequests[0].bids;
      expect(withMeta).toMatchObject({
        adomain: ["brand.example"],
        dealId: "DEAL-1",
        networkId: "1234",
        buyerId: "5678",
      });
      expect(withoutMeta).not.toHaveProperty("adomain");
      expect(withoutMeta).not.toHaveProperty("dealId");
      expect(payload.bidWon).toEqual([
        { bidderCode: "pubmatic", adUnitCode: "ad-unit-1", cpm: 1.5, adomain: ["brand.example"], dealId: "DEAL-1" },
      ]);
    });

    const bidCountAuction = (bidsPerRequest: (string | undefined)[][], bidsReceived: any[]) => ({
      auctionId: "auction-bid-count",
      bidderRequests: bidsPerRequest.map((adUnits, i) => ({
        bidderCode: `bidder${i + 1}`,
        bidderRequestId: `req-${i + 1}`,
        ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
        bids: adUnits.map((adUnitCode, j) => ({ bidId: `bid-${i + 1}-${j + 1}`, adUnitCode })),
      })),
      bidsReceived,
      noBids: [],
      timeoutBids: [],
    });

    it("reports totalBids: 0 when no bids are received", async () => {
      const payload = await analytics.toWitness(bidCountAuction([["ad-unit-1"], ["ad-unit-1"]], []), []);
      expect(payload.totalBids).toBe(0);
    });

    it("reports totalBids: 1 for a single received bid", async () => {
      const payload = await analytics.toWitness(
        bidCountAuction([["ad-unit-1"], ["ad-unit-1"]], [{ requestId: "bid-2-1", cpm: 1.2 }]),
        []
      );
      expect(payload.totalBids).toBe(1);
    });

    it("counts received bids with a cpm across bidder requests", async () => {
      const payload = await analytics.toWitness(
        bidCountAuction(
          [
            ["ad-unit-1", "ad-unit-2"],
            ["ad-unit-1", "ad-unit-2"],
          ],
          [
            { requestId: "bid-1-1", cpm: 1.2 },
            { requestId: "bid-1-2", cpm: 0 },
            { requestId: "bid-2-1", cpm: 0.8 },
            { requestId: "bid-2-2", cpm: null },
            { requestId: "bid-unrequested", cpm: 3 },
          ]
        ),
        []
      );
      expect(payload.totalBids).toBe(3);
    });

    it("sets the top-level adUnitCode to the first bid's ad unit", async () => {
      const payload = await analytics.toWitness(bidCountAuction([["ad-unit-1", "ad-unit-2"], ["ad-unit-3"]], []), []);
      expect(payload.adUnitCode).toBe("ad-unit-1");
    });

    it("skips bids without an ad unit when setting the top-level adUnitCode", async () => {
      const payload = await analytics.toWitness(bidCountAuction([[undefined], [undefined, "ad-unit-2"]], []), []);
      expect(payload.adUnitCode).toBe("ad-unit-2");
    });

    it("falls back to an 'unknown' adUnitCode when there are no bids", async () => {
      const payload = await analytics.toWitness(bidCountAuction([[], []], []), []);
      expect(payload.adUnitCode).toBe("unknown");
    });

    it("should extract splitTestAssignment from bidsReceived", async () => {
      const event = {
        auctionId: "auction-split-test",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [
                  {
                    inserter: "optable.co",
                    matcher: "matcher1",
                    source: "source1",
                  },
                ],
              },
            },
            bids: [
              {
                bidId: "bid-1",
                adUnitCode: "ad-unit-1",
                adUnitId: "ad-id-1",
                transactionId: "trans-1",
                src: "client",
              },
            ],
          },
        ],
        bidsReceived: [
          {
            requestId: "bid-1",
            cpm: 1.5,
            width: 300,
            height: 250,
            currency: "USD",
            adUnitCode: "ad-unit-1",
            ortb2Imp: {
              ext: {
                optable: {
                  splitTestAssignment: "treatment",
                },
              },
            },
          },
        ],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(event);

      // Get the stored auction and check the bid has splitTestAssignment
      const storedAuction = analytics["auctions"].get("auction-split-test");
      expect(storedAuction).toBeDefined();

      // The splitTestAssignment should be extracted and merged in toWitness
      const payload = await analytics.toWitness(storedAuction.auctionEnd, []);
      expect(payload.bidderRequests[0].bids[0].splitTestAssignment).toBe("treatment");
    });

    it("should handle missing splitTestAssignment gracefully", async () => {
      const event = {
        auctionId: "auction-no-split-test",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [
              {
                bidId: "bid-1",
                adUnitCode: "ad-unit-1",
                adUnitId: "ad-id-1",
                transactionId: "trans-1",
                src: "client",
              },
            ],
          },
        ],
        bidsReceived: [
          {
            requestId: "bid-1",
            cpm: 1.5,
            width: 300,
            height: 250,
            currency: "USD",
            adUnitCode: "ad-unit-1",
            // No ortb2Imp field
          },
        ],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(event);

      // Should not throw error and splitTestAssignment should be undefined
      const storedAuction = analytics["auctions"].get("auction-no-split-test");
      expect(storedAuction).toBeDefined();

      const payload = await analytics.toWitness(storedAuction.auctionEnd, []);
      expect(payload.bidderRequests[0].bids[0].splitTestAssignment).toBeUndefined();
    });

    it("should handle noBids and update status", async () => {
      const event = {
        auctionId: "auction-no-bids",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: { eids: [] },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [{ bidderRequestId: "req-1" }],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-no-bids");
      expect(storedAuction).toBeDefined();

      const payload = await analytics.toWitness(storedAuction!.auctionEnd, []);
      expect(payload.bidderRequests[0].status).toBe("NO_BID");
    });

    it("should handle timeoutBids via pendingTimeoutBids and update status in toWitness", async () => {
      // Simulate the bidTimeout event arriving before auctionEnd (the real Prebid flow)
      analytics["pendingTimeoutBids"].set("auction-timeout", [
        { bidderRequestId: "req-1", auctionId: "auction-timeout" },
      ]);

      const event = {
        auctionId: "auction-timeout",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: { eids: [] },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      await analytics.trackAuctionEnd(event);

      // pendingTimeoutBids should be cleaned up after trackAuctionEnd
      expect(analytics["pendingTimeoutBids"].has("auction-timeout")).toBe(false);

      // timeoutBids should be stored on the AuctionItem
      const storedAuction = analytics["auctions"].get("auction-timeout");
      expect(storedAuction!.timeoutBids).toHaveLength(1);

      // toWitness should mark the bidder request as TIMEOUT
      const payload = await analytics.toWitness(storedAuction!.auctionEnd, []);
      expect(payload.bidderRequests[0].status).toBe("TIMEOUT");
    });
  });

  describe("toWitness - advanced scenarios", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    it("should not mark a replayed auction as missed when Optable sources are present", async () => {
      const auctionEndEvent = {
        auctionId: "auction-replayed-with-cache",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, [], true);

      expect(result.missed).toBe(false);
    });

    describe("Prebid Server responses", () => {
      const s2sAuction = (bidsReceived: any[]) => ({
        auctionId: "auction-s2s",
        bidderRequests: [
          {
            bidderCode: "bidderA",
            bidderRequestId: "req-a",
            ortb2: { site: { domain: "example.com" } },
            bids: [
              { bidId: "bid-a1", adUnitCode: "slot-1" },
              { bidId: "bid-a2", adUnitCode: "slot-1" },
            ],
          },
        ],
        bidsReceived,
        noBids: [],
      });

      it("matches a bid by bidder and ad unit when its requestId matches no client bid", async () => {
        const result = await analytics.toWitness(
          s2sAuction([{ requestId: "s2s-xyz", bidderCode: "bidderA", adUnitCode: "slot-1", cpm: 1.5 }]),
          []
        );

        const [bid1, bid2] = (result.bidderRequests as any[])[0].bids;
        expect(bid1.cpm).toBe(1.5);
        expect(bid1.status).toBe("RECEIVED");
        expect(bid2.cpm).toBeUndefined();
        expect(result.totalBids).toBe(1);
        expect(result.unmatchedBids).toBeUndefined();
      });

      it("skips bids already matched by requestId when falling back", async () => {
        const result = await analytics.toWitness(
          s2sAuction([
            { requestId: "s2s-xyz", bidder: "bidderA", adUnitCode: "slot-1", cpm: 1.5 },
            { requestId: "bid-a1", bidderCode: "bidderA", adUnitCode: "slot-1", cpm: 2 },
          ]),
          []
        );

        const [bid1, bid2] = (result.bidderRequests as any[])[0].bids;
        expect(bid1.cpm).toBe(2);
        expect(bid2.cpm).toBe(1.5);
        expect(result.totalBids).toBe(2);
      });

      it("attaches seat bids to the s2s request when the seat differs from the requested bidder", async () => {
        const result = await analytics.toWitness(
          {
            auctionId: "auction-s2s-seat",
            bidderRequests: [
              {
                bidderCode: "prebidServer",
                bidderRequestId: "req-pbs",
                ortb2: { site: { domain: "example.com" } },
                bids: [{ bidId: "bid-pbs", adUnitCode: "slot-1", src: "s2s" }],
              },
            ],
            bidsReceived: [
              { requestId: null, bidderCode: "amx_ay", adUnitCode: "slot-1", cpm: 2.53, source: "s2s" },
              { requestId: null, bidderCode: "ix_ay", adUnitCode: "slot-1", cpm: 3.84, source: "s2s" },
            ],
            noBids: [],
          },
          []
        );

        const request = (result.bidderRequests as any[])[0];
        expect(request.bids.map((b: any) => [b.seat, b.cpm, b.src])).toEqual([
          ["amx_ay", 2.53, "s2s"],
          ["ix_ay", 3.84, "s2s"],
        ]);
        expect(request.bids[1].bidId).not.toBe(request.bids[0].bidId);
        expect(request.status).toBe("RECEIVED");
        expect(result.totalBids).toBe(2);
        expect(result.unmatchedBids).toBeUndefined();
      });

      it("does not give a seat bid the slot of a bid that arrives later with its own requestId", async () => {
        const result = await analytics.toWitness(
          {
            auctionId: "auction-s2s-order",
            bidderRequests: [
              {
                bidderCode: "prebidServer",
                bidderRequestId: "req-pbs",
                ortb2: { site: { domain: "example.com" } },
                bids: [{ bidId: "bid-pbs", adUnitCode: "slot-1", src: "s2s" }],
              },
            ],
            bidsReceived: [
              { requestId: null, bidderCode: "amx_ay", adUnitCode: "slot-1", cpm: 2.53, source: "s2s" },
              { requestId: "bid-pbs", bidderCode: "prebidServer", adUnitCode: "slot-1", cpm: 3.84, source: "s2s" },
            ],
            noBids: [],
          },
          []
        );

        const bids = (result.bidderRequests as any[])[0].bids;
        expect(bids.find((b: any) => b.bidId === "bid-pbs").cpm).toBe(3.84);
        expect(bids.find((b: any) => b.seat === "amx_ay").cpm).toBe(2.53);
        expect(result.totalBids).toBe(2);
      });

      it("attaches unknown seats to the first s2s request when two server bidders cover the ad unit", async () => {
        const result = await analytics.toWitness(
          {
            auctionId: "auction-s2s-two",
            bidderRequests: ["pbsA", "pbsB"].map((code) => ({
              bidderCode: code,
              bidderRequestId: `req-${code}`,
              ortb2: { site: { domain: "example.com" } },
              bids: [{ bidId: `bid-${code}`, adUnitCode: "slot-1", src: "s2s" }],
            })),
            bidsReceived: [
              { requestId: null, bidderCode: "amx_ay", adUnitCode: "slot-1", cpm: 2.53, source: "s2s" },
              { requestId: null, bidderCode: "ix_ay", adUnitCode: "slot-1", cpm: 3.84, source: "s2s" },
            ],
            noBids: [],
          },
          []
        );

        const [a, b] = result.bidderRequests as any[];
        expect(a.bids.map((x: any) => [x.seat, x.cpm])).toEqual([
          ["amx_ay", 2.53],
          ["ix_ay", 3.84],
        ]);
        expect(b.bids[0].cpm).toBeUndefined();
        expect(result.totalBids).toBe(2);
      });

      it("keeps seat bids unmatched when no s2s request covers the ad unit", async () => {
        const result = await analytics.toWitness(
          {
            auctionId: "auction-s2s-miss",
            bidderRequests: [
              {
                bidderCode: "prebidServer",
                bidderRequestId: "req-pbs",
                ortb2: { site: { domain: "example.com" } },
                bids: [{ bidId: "bid-pbs", adUnitCode: "slot-1", src: "s2s" }],
              },
            ],
            bidsReceived: [{ requestId: null, bidderCode: "amx_ay", adUnitCode: "slot-2", cpm: 2, source: "s2s" }],
            noBids: [],
          },
          []
        );

        expect(result.unmatchedBids).toBe(1);
        expect(result.totalBids).toBe(0);
      });

      it("counts a bid as unmatched when no bidder and ad unit fit", async () => {
        const result = await analytics.toWitness(
          s2sAuction([
            { requestId: "s2s-1", bidderCode: "other", adUnitCode: "slot-1", cpm: 1 },
            { requestId: "s2s-2", bidderCode: "bidderA", adUnitCode: "slot-9", cpm: 1 },
          ]),
          []
        );

        expect(result.unmatchedBids).toBe(2);
        expect(result.totalBids).toBe(0);
      });
    });

    it("should keep a replayed auction as missed when no Optable sources are present", async () => {
      const auctionEndEvent = {
        auctionId: "auction-replayed-no-cache",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" } },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, [], true);

      expect(result.missed).toBe(true);
    });

    it("should handle multiple bidder requests", async () => {
      const auctionEndEvent = {
        auctionId: "auction-multi",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1" }],
              },
            },
            bids: [],
          },
          {
            bidderCode: "bidder2",
            bidderRequestId: "req-2",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [{ inserter: "optable.co", matcher: "matcher2", source: "source2" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const bidWonEvent = {
        bidderCode: "bidder1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      const result = await analytics.toWitness(auctionEndEvent, [bidWonEvent]);

      expect(result.totalRequests).toBe(2);
      expect(result.bidderRequests).toHaveLength(2);
      expect(result.optableMatchers).toContain("matcher1");
      expect(result.optableMatchers).toContain("matcher2");
    });

    it("should handle mixed EIDs (optable and non-optable)", async () => {
      const auctionEndEvent = {
        auctionId: "auction-mixed-eids",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [
                  { inserter: "optable.co", matcher: "matcher1", source: "source1" },
                  { inserter: "other.com", matcher: "other-matcher", source: "other-source" },
                ],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const bidWonEvent = {
        bidderCode: "bidder1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      const result = await analytics.toWitness(auctionEndEvent, [bidWonEvent]);

      // Should only include optable EIDs
      expect(result.optableMatchers).toEqual(["matcher1"]);
      expect(result.optableMatchers).not.toContain("other-matcher");
    });

    it("should call custom analytics when available", async () => {
      const customData = { customProp: "customValue" };
      (window as any).optable = {
        customAnalytics: jest.fn().mockResolvedValue(customData),
      };

      const auctionEndEvent = {
        auctionId: "auction-custom",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const bidWonEvent = {
        bidderCode: "bidder1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      const result = await analytics.toWitness(auctionEndEvent, [bidWonEvent]);

      expect(window.optable.customAnalytics).toHaveBeenCalled();
      expect(result).toMatchObject(customData);

      delete (window as any).optable;
    });
  });

  describe("visibilitychange flush", () => {
    let sendBeaconMock: jest.Mock;
    let mockOptableWithDcn: OptableSDK;

    const fireHidden = () => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    };

    beforeEach(() => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      sendBeaconMock = jest.fn().mockReturnValue(true);
      (navigator as any).sendBeacon = sendBeaconMock;

      mockOptableWithDcn = {
        witness: jest.fn().mockResolvedValue(undefined),
        dcn: {
          host: "dcn.example.com",
          cookies: false,
          sessionID: "test-session-id",
          consent: {},
        },
      } as any;

      analytics = new OptablePrebidAnalytics(mockOptableWithDcn, {
        analytics: true,
      });
    });

    afterEach(() => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    });

    it("should flush pending auctions via sendBeacon when page becomes hidden", async () => {
      const event = {
        auctionId: "auction-unload",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      await analytics.trackAuctionEnd(event);

      // Confirm a timeout is pending
      const storedAuction = analytics["auctions"].get("auction-unload");
      expect(storedAuction!.auctionEndTimeoutId).not.toBeNull();

      fireHidden();

      // Allow the toWitness promise to resolve
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      const [url, blob] = sendBeaconMock.mock.calls[0];
      expect(url).toContain("/witness");
      const body = JSON.parse(await new Response(blob).text());
      expect(body.event).toBe("optable.prebid.auction");
      expect(body.properties.auctionId).toBe("auction-unload");
      expect(body.properties.bidWonAt).toBeNull();
    });

    it("should not flush when visibilityState is visible", async () => {
      const event = {
        auctionId: "auction-visible",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      await analytics.trackAuctionEnd(event);

      // Fire with visible state (e.g. tab becomes foreground)
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(sendBeaconMock).not.toHaveBeenCalled();
    });

    it("should not flush when analytics is disabled (analytics: false)", async () => {
      const disabledAnalytics = new OptablePrebidAnalytics(mockOptableWithDcn, {
        analytics: false,
      });

      const event = {
        auctionId: "auction-disabled",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      await disabledAnalytics.trackAuctionEnd(event);
      fireHidden();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(sendBeaconMock).not.toHaveBeenCalled();
      document.removeEventListener("visibilitychange", (disabledAnalytics as any).handleVisibilityChange);
    });

    it("should not flush auctions in sampling holdout (sampled=false)", async () => {
      // analytics: true but samplingRate: 0 → shouldSample() returns false → sampled=false
      const holdoutAnalytics = new OptablePrebidAnalytics(mockOptableWithDcn, {
        analytics: true,
        samplingRate: 0,
      });

      const event = {
        auctionId: "auction-holdout",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      await holdoutAnalytics.trackAuctionEnd(event);

      const storedAuction = holdoutAnalytics["auctions"].get("auction-holdout");
      expect(storedAuction!.sampled).toBe(false);

      fireHidden();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(sendBeaconMock).not.toHaveBeenCalled();
      document.removeEventListener("visibilitychange", (holdoutAnalytics as any).handleVisibilityChange);
    });

    it("should not flush auctions that have no pending timeout", async () => {
      jest.useFakeTimers();

      const auctionEndEvent = {
        auctionId: "auction-already-sent",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };
      const bidWonEvent = {
        auctionId: "auction-already-sent",
        bidderCode: "bidder1",
        requestId: "bid-1",
        adUnitCode: "ad-unit-1",
        cpm: 1.5,
      };

      await analytics.trackAuctionEnd(auctionEndEvent);
      await analytics.trackBidWon(bidWonEvent);

      // Let the bidWinTimeout fire — sends via witness and deletes the auction
      await jest.runAllTimersAsync();
      expect(mockOptableWithDcn.witness).toHaveBeenCalledTimes(1);

      jest.useRealTimers();

      // No auctions remain, so visibilitychange should not trigger sendBeacon
      fireHidden();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(sendBeaconMock).not.toHaveBeenCalled();
    });
  });

  describe("setHooks", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance, {
        debug: true,
      });
    });

    it("should track auctions that started but not finished as missed", () => {
      const mockPbjs = {
        getEvents: jest.fn().mockReturnValue([
          {
            eventType: "auctionInit",
            args: {
              auctionId: "incomplete-auction",
            },
          },
        ]),
        onEvent: jest.fn(),
      };

      analytics["setHooks"](mockPbjs);

      // Auction should be in missedAuctionIds since it started but hasn't ended
      expect(analytics["missedAuctionIds"].has("incomplete-auction")).toBe(true);
    });

    it("should not track auctions that completed before hooks as missed", () => {
      const mockPbjs = {
        getEvents: jest.fn().mockReturnValue([
          {
            eventType: "auctionInit",
            args: {
              auctionId: "complete-auction",
            },
          },
          {
            eventType: "auctionEnd",
            args: {
              auctionId: "complete-auction",
              timeout: 3000,
              bidderRequests: [
                {
                  bidderCode: "bidder1",
                  bidderRequestId: "req-1",
                  ortb2: {
                    site: { domain: "example.com" },
                    user: {
                      eids: [],
                    },
                  },
                  bids: [],
                },
              ],
              bidsReceived: [],
              noBids: [],
              timeoutBids: [],
            },
          },
        ]),
        onEvent: jest.fn(),
      };

      analytics["setHooks"](mockPbjs);

      // Auction should NOT be in missedAuctionIds since it both started and ended
      expect(analytics["missedAuctionIds"].has("complete-auction")).toBe(false);
    });

    it("should mark live auction as missed when it was in missedAuctionIds", () => {
      const mockPbjs = {
        getEvents: jest.fn().mockReturnValue([
          {
            eventType: "auctionInit",
            args: {
              auctionId: "late-auction",
            },
          },
        ]),
        onEvent: jest.fn(),
      };

      analytics["setHooks"](mockPbjs);

      // Verify it's tracked as missed initially
      expect(analytics["missedAuctionIds"].has("late-auction")).toBe(true);

      // Now trigger the live auctionEnd event
      const auctionEndCallback = mockPbjs.onEvent.mock.calls.find((call) => call[0] === "auctionEnd")[1];
      auctionEndCallback({
        auctionId: "late-auction",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      });

      // Should be removed from missedAuctionIds
      expect(analytics["missedAuctionIds"].has("late-auction")).toBe(false);

      // And auction should be marked as missed
      const auction = analytics["auctions"].get("late-auction");
      expect(auction?.missed).toBe(true);
    });

    describe("Comprehensive missed auction scenarios", () => {
      it("Scenario 1: auctionInit + auctionEnd both before load => missed", () => {
        const mockPbjs = {
          getEvents: jest.fn().mockReturnValue([
            {
              eventType: "auctionInit",
              args: { auctionId: "scenario-1" },
            },
            {
              eventType: "auctionEnd",
              args: {
                auctionId: "scenario-1",
                timeout: 3000,
                bidderRequests: [
                  {
                    bidderCode: "bidder1",
                    bidderRequestId: "req-1",
                    ortb2: {
                      site: { domain: "example.com" },
                      user: { eids: [] },
                    },
                    bids: [],
                  },
                ],
                bidsReceived: [],
                noBids: [],
                timeoutBids: [],
              },
            },
          ]),
          onEvent: jest.fn(),
        };

        analytics["setHooks"](mockPbjs);

        // Should NOT be in missedAuctionIds (was removed after seeing auctionEnd)
        expect(analytics["missedAuctionIds"].has("scenario-1")).toBe(false);

        // Auction should be tracked and marked as missed
        const auction = analytics["auctions"].get("scenario-1");
        expect(auction).toBeDefined();
        expect(auction?.missed).toBe(true);
      });

      it("Scenario 2: auctionInit before load + auctionEnd after load => missed", () => {
        const mockPbjs = {
          getEvents: jest.fn().mockReturnValue([
            {
              eventType: "auctionInit",
              args: { auctionId: "scenario-2" },
            },
            // No auctionEnd in past events
          ]),
          onEvent: jest.fn(),
        };

        analytics["setHooks"](mockPbjs);

        // Should be in missedAuctionIds (started before load, not ended yet)
        expect(analytics["missedAuctionIds"].has("scenario-2")).toBe(true);

        // Now trigger live auctionEnd
        const auctionEndCallback = mockPbjs.onEvent.mock.calls.find((call) => call[0] === "auctionEnd")[1];
        auctionEndCallback({
          auctionId: "scenario-2",
          timeout: 3000,
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: { eids: [] },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        });

        // Should be removed from missedAuctionIds
        expect(analytics["missedAuctionIds"].has("scenario-2")).toBe(false);

        // Auction should be marked as missed
        const auction = analytics["auctions"].get("scenario-2");
        expect(auction).toBeDefined();
        expect(auction?.missed).toBe(true);
      });

      it("Scenario 3: auctionInit + auctionEnd both after load => not missed", () => {
        const mockPbjs = {
          getEvents: jest.fn().mockReturnValue([
            // No past events for this auction
          ]),
          onEvent: jest.fn(),
        };

        analytics["setHooks"](mockPbjs);

        // Should NOT be in missedAuctionIds
        expect(analytics["missedAuctionIds"].has("scenario-3")).toBe(false);

        // Now trigger live auctionEnd
        const auctionEndCallback = mockPbjs.onEvent.mock.calls.find((call) => call[0] === "auctionEnd")[1];
        auctionEndCallback({
          auctionId: "scenario-3",
          timeout: 3000,
          bidderRequests: [
            {
              bidderCode: "bidder1",
              bidderRequestId: "req-1",
              ortb2: {
                site: { domain: "example.com" },
                user: { eids: [] },
              },
              bids: [],
            },
          ],
          bidsReceived: [],
          noBids: [],
          timeoutBids: [],
        });

        // Should still NOT be in missedAuctionIds
        expect(analytics["missedAuctionIds"].has("scenario-3")).toBe(false);

        // Auction should be marked as NOT missed
        const auction = analytics["auctions"].get("scenario-3");
        expect(auction).toBeDefined();
        expect(auction?.missed).toBe(false);
      });

      it("Scenario with bidWon: auctionEnd + bidWon both in past => accumulates bidWon correctly", async () => {
        jest.useFakeTimers();

        const witnessspy = jest.fn().mockResolvedValue(undefined);
        const testInstance = {
          witness: witnessspy,
        } as any;

        const testAnalytics = new OptablePrebidAnalytics(testInstance, {
          analytics: true,
          debug: true,
        });

        const mockPbjs = {
          getEvents: jest.fn().mockReturnValue([
            {
              eventType: "auctionInit",
              args: { auctionId: "scenario-bidwon" },
            },
            {
              eventType: "auctionEnd",
              args: {
                auctionId: "scenario-bidwon",
                timeout: 3000,
                bidderRequests: [
                  {
                    bidderCode: "bidder1",
                    bidderRequestId: "req-1",
                    ortb2: {
                      site: { domain: "example.com" },
                      user: { eids: [] },
                    },
                    bids: [
                      {
                        bidId: "bid-1",
                        adUnitCode: "ad-unit-1",
                        transactionId: "trans-1",
                      },
                    ],
                  },
                ],
                bidsReceived: [],
                noBids: [],
                timeoutBids: [],
              },
            },
            {
              eventType: "bidWon",
              args: {
                auctionId: "scenario-bidwon",
                bidderCode: "bidder1",
                requestId: "bid-1",
                adUnitCode: "ad-unit-1",
                cpm: 2.5,
              },
            },
          ]),
          onEvent: jest.fn(),
        };

        testAnalytics["setHooks"](mockPbjs);

        // Auction should be tracked
        const auction = testAnalytics["auctions"].get("scenario-bidwon");
        expect(auction).toBeDefined();
        expect(auction?.missed).toBe(true);
        expect(auction?.bidWonEvents).toHaveLength(1);
        expect(auction?.bidWonEvents[0].cpm).toBe(2.5);

        // Wait for timeout and check witness call
        await jest.runAllTimersAsync();

        expect(witnessspy).toHaveBeenCalledWith(
          "optable.prebid.auction",
          expect.objectContaining({
            auctionId: "scenario-bidwon",
            missed: true,
            bidWon: [
              expect.objectContaining({
                bidderCode: "bidder1",
                cpm: 2.5,
              }),
            ],
          })
        );

        jest.useRealTimers();
      });
    });

    it("should process missed bidWon events", async () => {
      jest.useFakeTimers();

      const witnessspy = jest.fn().mockResolvedValue(undefined);
      const testInstance = {
        witness: witnessspy,
      } as any;

      analytics = new OptablePrebidAnalytics(testInstance, {
        analytics: true,
        debug: true,
      });

      // First add an auction
      const auctionEvent = {
        auctionId: "auction-for-missed-bid",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };
      await analytics.trackAuctionEnd(auctionEvent);

      const mockPbjs = {
        getEvents: jest.fn().mockReturnValue([
          {
            eventType: "bidWon",
            args: {
              auctionId: "auction-for-missed-bid",
              bidderCode: "bidder1",
              requestId: "bid-1",
              adUnitCode: "ad-unit-1",
              cpm: 1.5,
            },
          },
        ]),
        onEvent: jest.fn(),
      };

      analytics["setHooks"](mockPbjs);
      await jest.runAllTimersAsync();
      jest.useRealTimers();

      expect(witnessspy).toHaveBeenCalledWith(
        "optable.prebid.auction",
        expect.objectContaining({
          auctionId: "auction-for-missed-bid",
          missed: true,
        })
      );
    });

    it("should register event callbacks", () => {
      const mockPbjs = {
        getEvents: jest.fn().mockReturnValue([]),
        onEvent: jest.fn(),
      };

      analytics["setHooks"](mockPbjs);

      expect(mockPbjs.onEvent).toHaveBeenCalledWith("bidTimeout", expect.any(Function));
      expect(mockPbjs.onEvent).toHaveBeenCalledWith("auctionEnd", expect.any(Function));
      expect(mockPbjs.onEvent).toHaveBeenCalledWith("bidWon", expect.any(Function));
    });

    it("should accumulate timeout bids into pendingTimeoutBids via live bidTimeout listener", () => {
      const capturedHandlers: Record<string, Function> = {};
      const mockPbjs = {
        getEvents: jest.fn().mockReturnValue([]),
        onEvent: jest.fn((event: string, handler: Function) => {
          capturedHandlers[event] = handler;
        }),
      };

      analytics["setHooks"](mockPbjs);

      // Simulate bidTimeout firing before auctionEnd
      capturedHandlers["bidTimeout"]([
        { auctionId: "auction-live-timeout", bidderRequestId: "req-1" },
        { auctionId: "auction-live-timeout", bidderRequestId: "req-2" },
      ]);

      expect(analytics["pendingTimeoutBids"].get("auction-live-timeout")).toHaveLength(2);
    });

    it("should replay missed bidTimeout events before processing missed auctionEnd", async () => {
      const mockPbjs = {
        getEvents: jest.fn().mockReturnValue([
          {
            eventType: "bidTimeout",
            args: [{ auctionId: "auction-missed-timeout", bidderRequestId: "req-1" }],
          },
          {
            eventType: "auctionEnd",
            args: {
              auctionId: "auction-missed-timeout",
              timeout: 3000,
              bidderRequests: [
                {
                  bidderCode: "bidder1",
                  bidderRequestId: "req-1",
                  ortb2: {
                    site: { domain: "example.com" },
                    user: { eids: [] },
                  },
                  bids: [],
                },
              ],
              bidsReceived: [],
              noBids: [],
            },
          },
        ]),
        onEvent: jest.fn(),
      };

      analytics["setHooks"](mockPbjs);

      // Wait for async trackAuctionEnd to complete
      await new Promise((resolve) => setTimeout(resolve, 10));

      const storedAuction = analytics["auctions"].get("auction-missed-timeout");
      expect(storedAuction!.timeoutBids).toHaveLength(1);

      const payload = await analytics.toWitness(storedAuction!.auctionEnd, []);
      expect(payload.bidderRequests[0].status).toBe("TIMEOUT");
    });
  });

  describe("splitTestAssignment", () => {
    // Build a minimal auction with one bid, optionally stamping a
    // splitTestAssignment onto the bid's ortb2Imp and/or the received bid.
    const makeAuction = (auctionId: string, bidStamp?: string, receivedStamp?: string) => ({
      auctionId,
      timeout: 3000,
      bidderRequests: [
        {
          bidderCode: "bidder1",
          bidderRequestId: "req-1",
          ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
          bids: [
            {
              bidId: "bid-1",
              adUnitCode: "ad-unit-1",
              adUnitId: "ad-id-1",
              transactionId: "trans-1",
              src: "client",
              ...(bidStamp ? { ortb2Imp: { ext: { optable: { splitTestAssignment: bidStamp } } } } : {}),
            },
          ],
        },
      ],
      bidsReceived: receivedStamp
        ? [
            {
              requestId: "bid-1",
              cpm: 1.5,
              width: 300,
              height: 250,
              currency: "USD",
              adUnitCode: "ad-unit-1",
              ortb2Imp: { ext: { optable: { splitTestAssignment: receivedStamp } } },
            },
          ]
        : [],
      noBids: [],
      timeoutBids: [],
    });

    it("reads the assignment stamped on the request bid's ortb2Imp", async () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);

      const payload = await analytics.toWitness(makeAuction("auction-request-stamp", "test"), []);

      expect(payload.bidderRequests[0].bids[0].splitTestAssignment).toBe("test");
    });

    it("reads the assignment stamped on a received bid's ortb2Imp", async () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);

      const event = makeAuction("auction-received-stamp", undefined, "test");
      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-received-stamp");
      const payload = await analytics.toWitness(storedAuction!.auctionEnd, []);

      expect(payload.bidderRequests[0].bids[0].splitTestAssignment).toBe("test");
    });

    it("leaves the assignment undefined when nothing is stamped on the bid", async () => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);

      const payload = await analytics.toWitness(makeAuction("auction-no-stamp"), []);

      expect(payload.bidderRequests[0].bids[0].splitTestAssignment).toBeUndefined();
    });
  });

  describe("EID sources and matchers across ext.eids and eids", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    it("dedupes sources but keeps every Optable matcher when ext.eids and eids share a source", async () => {
      const auctionEndEvent = {
        auctionId: "auction-dedup",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                ext: {
                  eids: [{ inserter: "optable.co", matcher: "matcher1", source: "optable.co" }],
                },
                eids: [{ inserter: "optable.co", matcher: "matcher2", source: "optable.co" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, []);

      // One source, but both matchers that resolved it
      expect(result.optableSources).toEqual(["optable.co"]);
      expect(result.optableMatchers).toEqual(["matcher1", "matcher2"]);
    });

    it("should preserve EIDs with different sources from ext.eids and eids", async () => {
      const auctionEndEvent = {
        auctionId: "auction-no-dedup",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                ext: {
                  eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1.optable.co" }],
                },
                eids: [{ inserter: "optable.co", matcher: "matcher2", source: "source2.optable.co" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, []);

      // Should have both sources since they're different
      expect(result.optableSources).toHaveLength(2);
      expect(result.optableSources).toContain("source1.optable.co");
      expect(result.optableSources).toContain("source2.optable.co");
      expect(result.optableMatchers).toHaveLength(2);
      expect(result.optableMatchers).toContain("matcher1");
      expect(result.optableMatchers).toContain("matcher2");
    });

    it("should handle empty ext.eids and only use eids", async () => {
      const auctionEndEvent = {
        auctionId: "auction-only-eids",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                ext: {
                  eids: [],
                },
                eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, []);

      expect(result.optableSources).toEqual(["source1"]);
      expect(result.optableMatchers).toEqual(["matcher1"]);
    });

    it("should handle missing ext.eids and only use eids", async () => {
      const auctionEndEvent = {
        auctionId: "auction-no-ext-eids",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, []);

      expect(result.optableSources).toEqual(["source1"]);
      expect(result.optableMatchers).toEqual(["matcher1"]);
    });

    it("should handle empty eids and only use ext.eids", async () => {
      const auctionEndEvent = {
        auctionId: "auction-only-ext-eids",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                ext: {
                  eids: [{ inserter: "optable.co", matcher: "matcher1", source: "source1" }],
                },
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, []);

      expect(result.optableSources).toEqual(["source1"]);
      expect(result.optableMatchers).toEqual(["matcher1"]);
    });

    it("dedupes sources but keeps every Optable matcher across several shared sources", async () => {
      const auctionEndEvent = {
        auctionId: "auction-multi-dedup",
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                ext: {
                  eids: [
                    { inserter: "optable.co", matcher: "matcher1", source: "optable.co" },
                    { inserter: "other.co", matcher: "other1", source: "other.co" },
                  ],
                },
                eids: [
                  { inserter: "optable.co", matcher: "matcher2", source: "optable.co" },
                  { inserter: "other.co", matcher: "other2", source: "other.co" },
                ],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      const result = await analytics.toWitness(auctionEndEvent, []);

      expect(result.optableSources).toEqual(["optable.co"]);
      expect(result.optableMatchers).toEqual(["matcher1", "matcher2"]);
      // Non-optable EIDs should be filtered out
      expect(result.optableMatchers).not.toContain("other1");
      expect(result.optableMatchers).not.toContain("other2");
    });

    it("keeps every Optable matcher through trackAuctionEnd when ext.eids and eids share a source", async () => {
      const event = {
        auctionId: "auction-track-dedup",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                ext: {
                  eids: [{ inserter: "optable.co", matcher: "matcher1", source: "optable.co" }],
                },
                eids: [{ inserter: "optable.co", matcher: "matcher2", source: "optable.co" }],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-track-dedup");
      expect(storedAuction).toBeDefined();

      const payload = await analytics.toWitness(storedAuction.auctionEnd, []);
      expect(payload.optableSources).toEqual(["optable.co"]);
      expect(payload.optableMatchers).toEqual(["matcher1", "matcher2"]);
    });
  });

  describe("trackAuctionEnd - edge cases", () => {
    beforeEach(() => {
      analytics = new OptablePrebidAnalytics(mockOptableInstance);
    });

    it("should handle bidsReceived with unknown bidId", async () => {
      const event = {
        auctionId: "auction-unknown-bid",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [],
          },
        ],
        bidsReceived: [
          {
            requestId: "unknown-bid-id",
            cpm: 1.5,
            width: 300,
            height: 250,
            currency: "USD",
          },
        ],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-unknown-bid");
      expect(storedAuction).toBeDefined();
    });

    it("should create new bid object when bid not in index", async () => {
      const event = {
        auctionId: "auction-new-bid",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: {
                eids: [],
              },
            },
            bids: [
              {
                bidId: "bid-1",
                adUnitCode: "ad-unit-1",
                adUnitId: "ad-id-1",
                transactionId: "trans-1",
                src: "client",
              },
            ],
          },
        ],
        bidsReceived: [
          {
            requestId: "bid-1",
            cpm: 2.0,
            width: 728,
            height: 90,
            currency: "EUR",
            adUnitCode: "ad-unit-2",
            adUnitId: "ad-id-2",
            transactionId: "trans-2",
            src: "server",
          },
        ],
        noBids: [],
        timeoutBids: [],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-new-bid");
      expect(storedAuction).toBeDefined();
    });

    it("should mark bids with NO_BID status when bids exist", async () => {
      const event = {
        auctionId: "auction-no-bid-with-bids",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: { eids: [] },
            },
            bids: [
              {
                bidId: "bid-1",
                adUnitCode: "ad-unit-1",
                adUnitId: "ad-id-1",
                transactionId: "trans-1",
                src: "client",
              },
            ],
          },
        ],
        bidsReceived: [],
        noBids: [{ bidderRequestId: "req-1" }],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-no-bid-with-bids");
      const payload = await analytics.toWitness(storedAuction!.auctionEnd, []);
      expect(payload.bidderRequests[0].status).toBe("NO_BID");
    });

    it("should mark bids with TIMEOUT status when bids exist", async () => {
      // Pre-populate pendingTimeoutBids as Prebid's BID_TIMEOUT fires before auctionEnd
      analytics["pendingTimeoutBids"].set("auction-timeout-with-bids", [
        { bidderRequestId: "req-1", auctionId: "auction-timeout-with-bids" },
      ]);

      const event = {
        auctionId: "auction-timeout-with-bids",
        timeout: 3000,
        bidderRequests: [
          {
            bidderCode: "bidder1",
            bidderRequestId: "req-1",
            ortb2: {
              site: { domain: "example.com" },
              user: { eids: [] },
            },
            bids: [
              {
                bidId: "bid-1",
                adUnitCode: "ad-unit-1",
                adUnitId: "ad-id-1",
                transactionId: "trans-1",
                src: "client",
              },
            ],
          },
        ],
        bidsReceived: [],
        noBids: [],
      };

      await analytics.trackAuctionEnd(event);

      const storedAuction = analytics["auctions"].get("auction-timeout-with-bids");
      const payload = await analytics.toWitness(storedAuction!.auctionEnd, []);
      expect(payload.bidderRequests[0].status).toBe("TIMEOUT");
    });
  });
});

describe("initPrebidAnalytics", () => {
  // A stub SDK instance exposing witness() and a dcn config, enough for
  // OptablePrebidAnalytics.
  function makeFakeSDK(node?: string) {
    const witness = jest.fn().mockResolvedValue(undefined);
    return { witness, dcn: { node } } as unknown as OptableSDK;
  }

  function loadedPrebid() {
    return { getEvents: jest.fn(() => []), onEvent: jest.fn() };
  }

  it("returns null when no prebid instance is provided", () => {
    const result = initPrebidAnalytics({ sdkInstance: makeFakeSDK(), pbjsInstance: undefined });

    expect(result).toBeNull();
  });

  it("hooks the passed prebid instance", () => {
    const pbjs = loadedPrebid();

    const result = initPrebidAnalytics({
      sdkInstance: makeFakeSDK("n"),
      pbjsInstance: pbjs,
    });

    expect(result).toBeInstanceOf(OptablePrebidAnalytics);
    expect(pbjs.onEvent).toHaveBeenCalledWith("auctionEnd", expect.any(Function));
  });

  it("enables analytics and forwards the analytics config to the collector", () => {
    const pbjs = loadedPrebid();

    const result = initPrebidAnalytics({
      sdkInstance: makeFakeSDK("n"),
      pbjsInstance: pbjs,
      analytics: { samplingRate: 0.25 },
    });

    expect(result!["config"].analytics).toBe(true);
    expect(result!["config"].samplingRate).toBe(0.25);
  });

  it("reports the tenant from the SDK instance's node in the payload", async () => {
    const pbjs = loadedPrebid();

    const result = initPrebidAnalytics({
      sdkInstance: makeFakeSDK("acme"),
      pbjsInstance: pbjs,
    });

    const auctionEndEvent = {
      auctionId: "auction-tenant",
      bidderRequests: [
        {
          bidderCode: "bidder1",
          bidderRequestId: "req-1",
          ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
          bids: [{ bidId: "bid-1", adUnitCode: "ad-unit-1", transactionId: "trans-1", src: "client" }],
        },
      ],
      bidsReceived: [],
      noBids: [],
      timeoutBids: [],
    };

    const payload = await result!.toWitness(auctionEndEvent, []);
    expect(payload.tenant).toBe("acme");
  });

  it("carries a splitTestAssignment stamped on the bid's ortb2Imp into the payload", async () => {
    const pbjs = loadedPrebid();

    const result = initPrebidAnalytics({
      sdkInstance: makeFakeSDK("n"),
      pbjsInstance: pbjs,
    });

    const auctionEndEvent = {
      auctionId: "auction-init-split",
      bidderRequests: [
        {
          bidderCode: "bidder1",
          bidderRequestId: "req-1",
          ortb2: { site: { domain: "example.com" }, user: { eids: [] } },
          bids: [
            {
              bidId: "bid-1",
              adUnitCode: "ad-unit-1",
              transactionId: "trans-1",
              src: "client",
              ortb2Imp: { ext: { optable: { splitTestAssignment: "test" } } },
            },
          ],
        },
      ],
      bidsReceived: [],
      noBids: [],
      timeoutBids: [],
    };

    const payload = await result!.toWitness(auctionEndEvent, []);
    expect(payload.bidderRequests[0].bids[0].splitTestAssignment).toBe("test");
  });
});
