// Merges a fresh targeting or tokenize response into a wrapper's rolling EID
// cache. Merge rules are documented in eid-cache.md; inputs are never mutated.
//
// Each source's ref from the response — UID2 refresh material, or whatever
// edge sends for another source — lives in the cache's refs sidecar, keyed by
// EID source, never on the EIDs themselves. Cached EIDs are wire EIDs: every
// consumer can hand them to bidding as-is, with nothing to strip.

// UID2 refresh material: the refresh response body, referenced from the
// targeting response refs map and carried in the cache's refs sidecar.
type Uid2RefData = {
  advertising_token: string;
  refresh_token: string;
  refresh_response_key: string;
  refresh_from: number;
  refresh_expires: number;
  identity_expires: number;
};

type CachedEid = {
  source: string;
  // Matching domain the edge labelled this EID with; absent counts as third-party.
  matcher?: string;
  uids?: Array<{
    id?: string;
    atype?: number;
    ext?: { optable?: { ref?: string | number } };
  }>;
};

type ResolvedCache = {
  ortb2?: { user?: { data?: unknown[]; eids?: CachedEid[] } };
  // Refresh material sidecar. On a wire targeting response the map is keyed
  // by opaque ref keys; in the merged cache it is keyed by EID source.
  refs?: Record<string, unknown>;
};

type StaleUid2 = { source: string; ref: Uid2RefData };

// Wrappers before the refs sidecar stored refresh material as _ref on the EID.
// Dropped on the way into the cache, and applied again by consumers that read a
// cache this SDK has not rewritten yet.
export function withoutLegacyRef<T extends object>(eid: T): T {
  if (!("_ref" in eid)) return eid;
  const { _ref: _dropped, ...clean } = eid as T & { _ref?: unknown };
  return clean as T;
}

const UID2_SOURCE = "uidapi.com";
const DEFAULT_MAX_UIDS_PER_EID = 2;

export function isUid2RefData(value: unknown): value is Uid2RefData {
  const v = value as Record<string, unknown> | null | undefined;
  return (
    !!v &&
    typeof v.advertising_token === "string" &&
    typeof v.refresh_token === "string" &&
    typeof v.refresh_response_key === "string" &&
    typeof v.refresh_from === "number" &&
    typeof v.refresh_expires === "number" &&
    typeof v.identity_expires === "number"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// The ref an EID points at via uids[0].ext.optable.ref, whichever source's it is.
// Own-property lookup only: an inherited key like "constructor" must not resolve.
function refFor(eid: CachedEid, refs?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!refs) return undefined;
  const refKey = eid.uids?.[0]?.ext?.optable?.ref;
  if (refKey === undefined || !Object.prototype.hasOwnProperty.call(refs, refKey)) return undefined;
  const ref = refs[refKey];
  return isRecord(ref) ? ref : undefined;
}

// Builds the cache's source-keyed refs sidecar from a response's EIDs and its
// opaque-keyed refs map.
//
// One entry per source, where the opaque keying could hold several: the last
// EID for a source wins, matching which one mergeCache keeps.
export function resolveRefs(
  eids: CachedEid[],
  refs?: Record<string, unknown>
): Record<string, Record<string, unknown>> {
  const bySource: Record<string, Record<string, unknown>> = {};
  eids.forEach((eid) => {
    const ref = refFor(eid, refs);
    if (ref) {
      bySource[eid.source] = ref;
    } else {
      delete bySource[eid.source];
    }
  });
  return bySource;
}

// The source's ref data when the cache holds one usable for a refresh, else null.
export function getRefData(cache: ResolvedCache | null | undefined, source: string): Uid2RefData | null {
  const ref = cache?.refs?.[source];
  return isUid2RefData(ref) && ref.refresh_token && ref.refresh_response_key ? ref : null;
}

function refOf(cache: ResolvedCache | null | undefined, source: string): Record<string, unknown> | undefined {
  const refs = cache?.refs;
  if (!refs || !Object.prototype.hasOwnProperty.call(refs, source)) return undefined;
  const ref = refs[source];
  return isRecord(ref) ? ref : undefined;
}

// True once the source's ref is past the optable.expiresAt edge set on it, in
// epoch ms. A source without one never expires on its own.
export function isExpired(cache: ResolvedCache | null | undefined, source: string, now: number = Date.now()): boolean {
  const optable = refOf(cache, source)?.optable;
  const expiresAt = isRecord(optable) ? optable.expiresAt : undefined;
  return typeof expiresAt === "number" && expiresAt <= now;
}

/**
 * Drops every expired source, EID and refs entry together. Returns the cache
 * itself when nothing expired. Readers that hand EIDs to bidding apply it,
 * since a stored cache can outlive its sources between writes.
 */
export function withoutExpired<T extends ResolvedCache>(cache: T, now?: number): T;
export function withoutExpired<T extends ResolvedCache>(cache: T | null, now?: number): T | null;
export function withoutExpired<T extends ResolvedCache>(cache: T | null, now: number = Date.now()): T | null {
  const eids = cache?.ortb2?.user?.eids;
  if (!cache || !eids?.some((eid) => isExpired(cache, eid.source, now))) return cache;

  const refs = { ...cache.refs };
  const live = eids.filter((eid) => {
    if (!isExpired(cache, eid.source, now)) return true;
    delete refs[eid.source];
    return false;
  });
  return { ...cache, ortb2: { ...cache.ortb2, user: { ...cache.ortb2?.user, eids: live } }, refs };
}

// UID2 tokens carry a refresh_from timestamp; past it they need refreshing.
export function isUid2Stale(cache: ResolvedCache | null | undefined, source: string = UID2_SOURCE): boolean {
  const ref = getRefData(cache, source);
  if (!ref) return false;
  return Date.now() > (ref.refresh_from || 0);
}

// Normalizes a wire response into the cache format: source-keyed refs,
// ref pointers stripped, every other field kept. Never mutates its input.
//
// Idempotent, so it is safe on anything: a value with no pointers left is
// already in cache format and its refs pass through, rather than being
// resolved against pointers that are no longer there.
export function replaceCache<T extends ResolvedCache>(response: T): T {
  const user = response.ortb2?.user;
  const eids = user?.eids ?? [];
  const wireShaped = eids.some((eid) => eid.uids?.[0]?.ext?.optable?.ref !== undefined);
  const copy = { ...response, refs: wireShaped ? resolveRefs(eids, response.refs) : { ...response.refs } };
  if (user?.eids) {
    copy.ortb2 = {
      ...response.ortb2,
      user: {
        ...user,
        eids: eids.map((eid) => ({ ...withoutLegacyRef(eid), uids: (eid.uids ?? []).map(stripRefPointer) })),
      },
    };
  }
  return copy;
}

/**
 * Merges a fresh response into the cached one. Both arguments are in cache
 * format — source-keyed refs, no ext.optable.ref pointers — and so is the
 * result. The cache read back from storage already is, since setTargeting
 * writes through replaceCache; a wire response goes through replaceCache
 * first.
 *
 * An EID whose matcher is in nonOverridingMatchers never displaces one held on
 * that source from a matcher that is not. Unset, every new EID wins its source.
 *
 * Expired sources are dropped from both sides before the merge.
 */
export function mergeCache(
  newObj: ResolvedCache | null | undefined,
  oldObj: ResolvedCache | null | undefined,
  options?: { maxUidsPerEid?: number; nonOverridingMatchers?: string[] }
): { merged: ResolvedCache; staleUid2s: StaleUid2[] } {
  const oldEids = oldObj?.ortb2?.user?.eids || [];
  const newEids = newObj?.ortb2?.user?.eids || [];
  const maxUids = options?.maxUidsPerEid ?? DEFAULT_MAX_UIDS_PER_EID;

  const nonOverriding = new Set(options?.nonOverridingMatchers ?? []);
  const yieldsToHeld = (eid: CachedEid): boolean => !!eid.matcher && nonOverriding.has(eid.matcher);

  // Copies are wire-clean: capped uids, and the ref pointer into the response
  // refs map is dropped since the sidecar replaces it.
  const copyOf = (eid: CachedEid): CachedEid => ({
    ...withoutLegacyRef(eid),
    uids: (eid.uids || []).slice(0, maxUids).map(stripRefPointer),
  });

  const eidMap = new Map<string, CachedEid>();
  const now = Date.now();
  const refs: Record<string, Record<string, unknown>> = {};

  // Every old EID is a candidate, contested sources included: the collision is
  // settled below rather than by arrival order.
  oldEids.forEach((eid) => {
    if (!eid.uids?.length || isExpired(oldObj, eid.source, now)) return;
    eidMap.set(eid.source, copyOf(eid));
    const ref = refOf(oldObj, eid.source);
    if (ref) {
      refs[eid.source] = ref;
    }
  });

  // New EIDs take their source, refs included: a source re-resolved without one
  // has its stale entry dropped, and one sent with no uids is revoked. A
  // first-party EID yields to a third-party one held, revocation included.
  newEids.forEach((eid) => {
    if (isExpired(newObj, eid.source, now)) return;
    const held = eidMap.get(eid.source);
    if (held && yieldsToHeld(eid) && !yieldsToHeld(held)) return;

    if (!eid.uids?.length) {
      eidMap.delete(eid.source);
      delete refs[eid.source];
      return;
    }

    eidMap.set(eid.source, copyOf(eid));
    const ref = refOf(newObj, eid.source);
    if (ref) {
      refs[eid.source] = ref;
    } else {
      delete refs[eid.source];
    }
  });

  const mergedEids: CachedEid[] = [];
  const staleUid2s: StaleUid2[] = [];
  eidMap.forEach((eid) => {
    mergedEids.push(eid);
  });

  const merged: ResolvedCache = {
    ortb2: {
      user: {
        data: newObj?.ortb2?.user?.data || oldObj?.ortb2?.user?.data || [],
        eids: mergedEids,
      },
    },
    refs,
  };

  eidMap.forEach((eid) => {
    const ref = getRefData(merged, eid.source);
    if (ref && eid.source === UID2_SOURCE && isUid2Stale(merged, eid.source)) {
      staleUid2s.push({ source: eid.source, ref });
    }
  });

  return { merged, staleUid2s };
}

type CachedUid = NonNullable<CachedEid["uids"]>[number];

function stripRefPointer(uid: CachedUid): CachedUid {
  const optable = uid.ext?.optable;
  if (!optable || optable.ref === undefined) return uid;

  const { ref: _dropped, ...restOptable } = optable;
  const copy: CachedUid = { ...uid };
  if (Object.keys(restOptable).length) {
    copy.ext = { ...uid.ext, optable: restOptable };
  } else {
    const { optable: _optable, ...restExt } = uid.ext!;
    if (Object.keys(restExt).length) {
      copy.ext = restExt;
    } else {
      delete copy.ext;
    }
  }
  return copy;
}

export { UID2_SOURCE };
export type { CachedEid, ResolvedCache, StaleUid2, Uid2RefData };
