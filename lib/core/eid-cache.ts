// Merges a fresh targeting or tokenize response into a wrapper's rolling EID
// cache. Merge rules are documented in eid-cache.md; inputs are never mutated.
//
// What the cache knows about each source besides its EID lives in the ids
// sidecar, keyed by EID source — never on the EIDs themselves. Cached EIDs are
// wire EIDs: every consumer can hand them to bidding as-is, with nothing to
// strip. The EIDs decide which sources exist; ids never adds one.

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

// fetchedAt is the epoch ms of the request that resolved the source's EID;
// absent means its age is unknown, which counts as older than any known age.
// ref is the source's refresh material, such as a UID2 refresh response.
type SourceState = { fetchedAt?: number; ref?: unknown };

type ResolvedCache = {
  ortb2?: { user?: { data?: unknown[]; eids?: CachedEid[] } };
  // On a wire targeting response the map is keyed by opaque ref keys. In the
  // cache it is keyed by EID source and copied from ids, for readers that
  // predate ids.
  refs?: Record<string, unknown>;
  ids?: Record<string, SourceState>;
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

// The validated ref data an EID points at via uids[0].ext.optable.ref.
// Own-property lookup only: an inherited key like "constructor" must not resolve.
function refFor(eid: CachedEid, refs?: Record<string, unknown>): Uid2RefData | undefined {
  if (!refs) return undefined;
  const refKey = eid.uids?.[0]?.ext?.optable?.ref;
  if (refKey === undefined || !Object.prototype.hasOwnProperty.call(refs, refKey)) return undefined;
  const ref = refs[refKey];
  return isUid2RefData(ref) ? ref : undefined;
}

// Builds the cache's source-keyed refs sidecar from a response's EIDs and its
// opaque-keyed refs map.
//
// One entry per source, where the opaque keying could hold several: the last
// EID for a source wins, matching which one mergeCache keeps.
export function resolveRefs(eids: CachedEid[], refs?: Record<string, unknown>): Record<string, Uid2RefData> {
  const bySource: Record<string, Uid2RefData> = {};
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
  const ref = stateOf(cache, source).ref;
  return isUid2RefData(ref) && ref.refresh_token && ref.refresh_response_key ? ref : null;
}

// UID2 tokens carry a refresh_from timestamp; past it they need refreshing.
export function isUid2Stale(cache: ResolvedCache | null | undefined, source: string = UID2_SOURCE): boolean {
  const ref = getRefData(cache, source);
  if (!ref) return false;
  return Date.now() > (ref.refresh_from || 0);
}

// Falls back to refs for a cache written before ids, and for a wire response
// after replaceCache, which carries refs but no ids.
function stateOf(cache: ResolvedCache | null | undefined, source: string): SourceState {
  const state = cache?.ids?.[source];
  const fetchedAt = typeof state?.fetchedAt === "number" ? state.fetchedAt : undefined;
  return { fetchedAt, ref: state?.ref ?? cache?.refs?.[source] };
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
 * format — source-keyed refs or ids, no ext.optable.ref pointers — and so is
 * the result. The cache read back from storage already is, since setTargeting
 * writes through replaceCache; a wire response goes through replaceCache
 * first.
 *
 * An EID whose matcher is in nonOverridingMatchers never displaces one held on
 * that source from a matcher that is not. Unset, every new EID wins its source.
 *
 * Between EIDs of equal standing, the newer fetchedAt wins the source. now is
 * the fetchedAt of new EIDs that carry none, and defaults to the current time;
 * pass the time the request was sent, so a response that lands after a newer
 * one does not undo it. Pass null when newObj is itself a cache, so EIDs of
 * unknown age stay that way.
 */
export function mergeCache(
  newObj: ResolvedCache | null | undefined,
  oldObj: ResolvedCache | null | undefined,
  options?: { maxUidsPerEid?: number; nonOverridingMatchers?: string[]; now?: number | null }
): { merged: ResolvedCache; staleUid2s: StaleUid2[] } {
  const oldEids = oldObj?.ortb2?.user?.eids || [];
  const newEids = newObj?.ortb2?.user?.eids || [];
  const maxUids = options?.maxUidsPerEid ?? DEFAULT_MAX_UIDS_PER_EID;

  const now = options?.now === undefined ? Date.now() : options.now;

  const nonOverriding = new Set(options?.nonOverridingMatchers ?? []);
  const yieldsToHeld = (eid: CachedEid): boolean => !!eid.matcher && nonOverriding.has(eid.matcher);

  // Copies are wire-clean: capped uids, and the ref pointer into the response
  // refs map is dropped since the sidecar replaces it.
  const copyOf = (eid: CachedEid): CachedEid => ({
    ...withoutLegacyRef(eid),
    uids: (eid.uids || []).slice(0, maxUids).map(stripRefPointer),
  });

  const eidMap = new Map<string, CachedEid>();
  const ids: Record<string, SourceState> = {};
  const setState = (source: string, fetchedAt: number | null | undefined, ref: unknown) => {
    const state: SourceState = {};
    if (typeof fetchedAt === "number") state.fetchedAt = fetchedAt;
    if (ref !== undefined) state.ref = ref;
    ids[source] = state;
  };

  // Every old EID is a candidate, contested sources included: the collision is
  // settled below rather than by arrival order.
  oldEids.forEach((eid) => {
    if (!eid.uids?.length) return;
    eidMap.set(eid.source, copyOf(eid));
    const { fetchedAt, ref } = stateOf(oldObj, eid.source);
    setState(eid.source, fetchedAt, ref);
  });

  // New EIDs take their source, state included: a source re-resolved without
  // a ref has its stale one dropped, and one sent with no uids is revoked. A
  // first-party EID yields to a third-party one held, revocation included.
  // Between equals, a held EID fetched later stays, revocation included.
  newEids.forEach((eid) => {
    const held = eidMap.get(eid.source);
    const incoming = stateOf(newObj, eid.source);
    const fetchedAt = incoming.fetchedAt ?? now;
    if (held && yieldsToHeld(eid) && !yieldsToHeld(held)) return;
    const outranksHeld = !!held && yieldsToHeld(held) && !yieldsToHeld(eid);
    if (held && !outranksHeld && (ids[eid.source]?.fetchedAt ?? -Infinity) > (fetchedAt ?? -Infinity)) return;

    if (!eid.uids?.length) {
      eidMap.delete(eid.source);
      delete ids[eid.source];
      return;
    }

    eidMap.set(eid.source, copyOf(eid));
    setState(eid.source, fetchedAt, incoming.ref);
  });

  const refs: Record<string, unknown> = {};
  Object.entries(ids).forEach(([source, state]) => {
    if (state.ref !== undefined) refs[source] = state.ref;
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
    ids,
  };

  const uid2Ref = getRefData(merged, UID2_SOURCE);
  if (uid2Ref && isUid2Stale(merged)) {
    staleUid2s.push({ source: UID2_SOURCE, ref: uid2Ref });
  }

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
export type { CachedEid, ResolvedCache, SourceState, StaleUid2, Uid2RefData };
