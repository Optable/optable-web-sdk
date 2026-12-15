import type { ResolvedConfig, MatcherOverride } from "../config";
import { determineABTest } from "./abTest";
import { fetch } from "../core/network";
import { LocalStorage } from "../core/storage";
import { DEFAULT_RESOLVED_CACHE_KEY } from "../core/storage-keys";
import { isBot } from "../addons/botDetection";
import * as ortb2 from "iab-openrtb/v26";
import * as adcom from "iab-adcom";
import { sendTargetingUpdateEvent } from "../core/events/cache-refresh";
import { flagEnabled } from "../core/flags";
import { debugLog } from "../core/log";

type Identifier = {
  id: string;
};

type AudienceIdentifiers = {
  ids: Identifier[];
  provider: string;
  rtb_segtax: number; // taxonomy identifier for RTB UserSegments
  keyspace?: string; // targeting key for integrations allowing for key/values targeting
};

type UserIdentifiers = {
  ids: Identifier[];
  provider: string;
};

type TargetingRequest = {
  ids: string[];
  hids?: string[];
};

type TargetingResponse = {
  audience?: AudienceIdentifiers[];
  user?: UserIdentifiers[];
  ortb2: { user: ortb2.User };
  // Additional metadata about the targeting response referenced from ortb2.
  refs?: Record<string, unknown>;
  // Identifiers that matched and were used to generate the targeting response.
  resolved_ids?: string[];
  // A/B test ID
  ab_test_id?: string;
  // Split test's variant label that served the request.
  split_test_assignment?: string;
  // Split test's slug
  split_test?: string;
  // Integration's slug (attached to the variant) that served the request
  integration?: string;
};

const TARGETING_DONE_KEY = "OPTABLE_TARGETING_DONE";

export const SPLIT_TEST_CONTROL = "test";

async function Targeting(config: ResolvedConfig, req: TargetingRequest): Promise<TargetingResponse> {
  const searchParams = new URLSearchParams();
  req.ids.forEach((id) => searchParams.append("id", id));
  req.hids?.forEach((id) => searchParams.append("hid", id));
  const abTest = determineABTest(config.abTests);
  if (abTest) {
    searchParams.append("ab_test_id", abTest.id);
    if (abTest.matcher_override) {
      // Sort by rank to ensure proper order
      const sortedOverrides = [...abTest.matcher_override].sort((a, b) => a.rank - b.rank);
      sortedOverrides.forEach((override) => {
        searchParams.append("matcher_override", override.id);
      });
    }
    if (abTest.skipMatchers) {
      searchParams.append("skip_matchers", abTest.skipMatchers.join(","));
    }
    if (abTest.skipResolvers) {
      searchParams.append("skip_resolvers", abTest.skipResolvers.join(","));
    }
  }

  if (config.additionalTargetingSignals?.ref) {
    searchParams.append("ref", `${window.location.protocol}//${window.location.host}${window.location.pathname}`);
  }

  const ls = new LocalStorage(config);
  const id5Signature = config.additionalTargetingSignals?.id5Signature && ls.getID5Signature();
  if (id5Signature) {
    searchParams.append("id5_signature", id5Signature);
  }

  const path = "/v2/targeting?" + searchParams.toString();

  const response: TargetingResponse = await fetch(path, config, {
    method: "GET",
    headers: { Accept: "application/json" },
  });

  if (response) {
    // An arm that skipped matchers resolved a deliberately smaller set, so
    // carrying cached EIDs forward would put back what the arm left out.
    const armRestrictedResolution = !!(
      abTest?.skipMatchers?.length ||
      abTest?.skipResolvers?.length ||
      abTest?.matcher_override?.length
    );
    // A held-out visitor must not keep previously cached EIDs.
    const heldOut = response.split_test_assignment === SPLIT_TEST_CONTROL;
    if (heldOut) {
      ls.clearTargeting();
      try {
        localStorage.removeItem(config.resolvedCacheKey ?? DEFAULT_RESOLVED_CACHE_KEY);
      } catch {
        // localStorage unavailable
      }
    }
    const stored = ls.setTargeting(response, {
      merge: !armRestrictedResolution && !heldOut,
      requestIds: [...req.ids, ...(req.hids ?? [])],
    });

    // Report the cache, not the response: after a carry-over the two differ,
    // and a listener that trusted the response would miss the carried EIDs.
    sendTargetingUpdateEvent(config, stored);
  }

  return response;
}

function TargetingFromCache(config: ResolvedConfig): TargetingResponse | null {
  const ls = new LocalStorage(config);
  return ls.getTargeting();
}

function TargetingClearCache(config: ResolvedConfig) {
  const ls = new LocalStorage(config);
  ls.clearTargeting();
}

/**
 * Skip targeting for bots by marking targeting as already done, so a wrapper's
 * session guard (TargetingOncePerSession) skips the edge call. No-op for real
 * users. Returns whether the request was identified as a bot.
 */
export function SkipTargetingForBots(): boolean {
  try {
    if (typeof isBot === "function" && isBot()) {
      markTargetingResolved();
      return true;
    }
  } catch {
    // isBot is unavailable or threw; fall through and treat as a real user.
  }
  return false;
}

/**
 * Resolves targeting at most once per session and never rejects, the shape a
 * wrapper needs: skipped when the marker is already set, marked on success,
 * and a failed call resolves null so identity resolution cannot break the page.
 *
 * Typed structurally rather than against OptableSDK so edge does not depend on
 * the class that imports it.
 */
export async function TargetingOncePerSession(
  sdk: { targeting: (input?: string | TargetingRequest) => Promise<TargetingResponse> },
  input?: string | TargetingRequest
): Promise<TargetingResponse | null> {
  let alreadyResolved = false;
  try {
    // sessionStorage unavailable leaves this false, so we resolve rather than skip.
    alreadyResolved = sessionStorage.getItem(TARGETING_DONE_KEY) === "1" && !flagEnabled("optableForceTargeting");
  } catch {
    // Ignored.
  }

  if (alreadyResolved) {
    debugLog("log", "Targeting: already resolved this session");
    return null;
  }

  try {
    const response = await sdk.targeting(input);
    markTargetingResolved();
    debugLog("log", "Targeting: resolved");
    return response;
  } catch (err) {
    debugLog("error", "Targeting: failed", err);
    return null;
  }
}

// Marks targeting as resolved for the rest of the session.
function markTargetingResolved(): void {
  try {
    sessionStorage.setItem(TARGETING_DONE_KEY, "1");
  } catch {
    // sessionStorage unavailable; the guard just never trips.
  }
}

// Prebid.js supports setting ortb2 object for compatible bidder adapters.
//
// We return the contents to be merged in ortb2 and passed to
// bidder adapters via mergeConfig(ortb2)... the caller is free
// to append additional objects before setting the final result.
//
// References:
// https://docs.prebid.org/features/firstPartyData.html#segments-and-taxonomy
// https://iabtechlab.com/wp-content/uploads/2021/03/IABTechLab_Taxonomy_and_Data_Transparency_Standards_to_Support_Seller-defined_Audience_and_Context_Signaling_2021-03.pdf
//
// Deprecated: prefer the ortb2 field in the targeting response.
type PrebidORTB2 = { user: ortb2.User };

function PrebidORTB2(tdata: TargetingResponse | null): PrebidORTB2 {
  return {
    user: {
      data: (tdata?.audience ?? []).map((identifiers) => ({
        name: identifiers.provider,
        segment: identifiers.ids,
        ext: { segtax: identifiers.rtb_segtax },
      })),
      ext: {
        eids: (tdata?.user ?? []).map((identifiers) => ({
          source: identifiers.provider,
          uids: identifiers.ids.map(({ id }) => ({ id, atype: adcom.AgentType.PERSON_BASED })),
        })),
      },
    },
  };
}

type TargetingKeyValues = Record<string, string[]>;

function TargetingKeyValues(tdata: TargetingResponse | null): TargetingKeyValues {
  const result: TargetingKeyValues = {};

  if (!tdata) {
    return result;
  }

  for (const identifiers of tdata.audience ?? []) {
    if (identifiers.keyspace) {
      if (!(identifiers.keyspace in result)) {
        result[identifiers.keyspace] = [];
      }
      result[identifiers.keyspace].push(...identifiers.ids.map((el) => el.id));
    }
  }

  return result;
}

export { Targeting, TargetingFromCache, TargetingClearCache, PrebidORTB2, TargetingKeyValues };
export default Targeting;
export type { TargetingResponse, TargetingRequest, MatcherOverride };
