// Merges a fresh targeting or tokenize response into a wrapper's rolling EID
// cache. Merge rules are documented in eid-cache.md; inputs are never mutated.
//
// What the cache knows about each source besides its EID lives in the refs
// sidecar, keyed by EID source — never on the EIDs themselves. Cached EIDs are
// wire EIDs: every consumer can hand them to bidding as-is, with nothing to
// strip. The EIDs decide which sources exist; refs never adds one.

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

// The cache's timers for a source, in epoch ms. fetchedAt is when the request
// that resolved its EID was sent; absent means its age is unknown, which counts
// as older than any known age. Past refreshAt the source should be fetched
// again; past expiresAt it is no longer served.
type RefTimes = { fetchedAt?: number; refreshAt?: number; expiresAt?: number };

// A source's refs entry: the vendor's refresh material, if any, with the
// cache's timers under optable so they never collide with vendor fields.
type SourceRef = Record<string, unknown> & { optable?: RefTimes };

type ResolvedCache = {
  ortb2?: { user?: { data?: unknown[]; eids?: CachedEid[] } };
  // On a wire targeting response the map is keyed by opaque ref keys; in the
  // cache it is keyed by EID source and holds a SourceRef per cached source.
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

// The ref an EID points at via uids[0].ext.optable.ref, whichever vendor's it is.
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

// The source's ref data when the cache holds one usable for a refresh, else
// null. Returned as the vendor sent it, without the cache's timers.
export function getRefData(cache: ResolvedCache | null | undefined, source: string): Uid2RefData | null {
  const ref = refOf(cache, source);
  if (!isUid2RefData(ref) || !ref.refresh_token || !ref.refresh_response_key) return null;
  const { optable: _timers, ...material } = ref as Uid2RefData & { optable?: RefTimes };
  return material;
}

// UID2 tokens carry a refresh_from timestamp; past it they need refreshing.
export function isUid2Stale(cache: ResolvedCache | null | undefined, source: string = UID2_SOURCE): boolean {
  const ref = getRefData(cache, source);
  if (!ref) return false;
  return Date.now() > (ref.refresh_from || 0);
}

function refOf(cache: ResolvedCache | null | undefined, source: string): SourceRef | undefined {
  const refs = cache?.refs;
  if (!refs || !Object.prototype.hasOwnProperty.call(refs, source)) return undefined;
  const ref = refs[source];
  return isRecord(ref) ? ref : undefined;
}

const timeOf = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

// Timers a vendor's own refresh material carries. UID2 is the only vendor that
// sends any today; another one's belongs here rather than in the merge. A UID2
// entry lives until its refresh token expires, since until then a refresh can
// still restore it.
function vendorTimes(ref: Record<string, unknown>): RefTimes {
  if (isUid2RefData(ref)) return { refreshAt: ref.refresh_from, expiresAt: ref.refresh_expires };
  return {};
}

// Timers set under optable, by edge or by an earlier write, win over the
// vendor's, which only fill in what is missing.
export function refTimes(ref: unknown): RefTimes {
  if (!isRecord(ref)) return {};
  const set: Record<string, unknown> = isRecord(ref.optable) ? ref.optable : {};
  const vendor = vendorTimes(ref);
  return {
    fetchedAt: timeOf(set.fetchedAt),
    refreshAt: timeOf(set.refreshAt) ?? vendor.refreshAt,
    expiresAt: timeOf(set.expiresAt) ?? vendor.expiresAt,
  };
}

/**
 * The refs entry stored for a source resolved at fetchedAt: the vendor's
 * material, if any, with every known timer under optable. A writer that
 * replaces a source's material, such as a UID2 refresh, rebuilds the entry
 * through this so the timers follow the new material.
 */
export function stampRef(ref: unknown, fetchedAt: number | null | undefined): SourceRef {
  const base = isRecord(ref) ? ref : {};
  const { refreshAt, expiresAt } = refTimes(base);
  const optable: RefTimes = {};
  if (typeof fetchedAt === "number") optable.fetchedAt = fetchedAt;
  if (refreshAt !== undefined) optable.refreshAt = refreshAt;
  if (expiresAt !== undefined) optable.expiresAt = expiresAt;
  return { ...base, optable };
}

export function isExpired(cache: ResolvedCache | null | undefined, source: string, now: number = Date.now()): boolean {
  const { expiresAt } = refTimes(refOf(cache, source));
  return expiresAt !== undefined && expiresAt <= now;
}

/**
 * Drops every source past its expiresAt, refs entry included. Returns the cache
 * itself when nothing expired. Readers that hand EIDs to bidding apply it, since
 * a stored cache can outlive its sources between writes.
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
 * Between EIDs of equal standing, the newer fetchedAt wins the source. now is
 * the fetchedAt of new EIDs that carry none, and defaults to the current time;
 * pass the time the request was sent, so a response that lands after a newer
 * one does not undo it. Pass null when newObj is itself a cache, so EIDs of
 * unknown age stay that way.
 *
 * Sources past their expiresAt are dropped from both sides before the merge.
 */
export function mergeCache(
  newObj: ResolvedCache | null | undefined,
  oldObj: ResolvedCache | null | undefined,
  options?: { maxUidsPerEid?: number; nonOverridingMatchers?: string[]; now?: number | null }
): { merged: ResolvedCache; staleUid2s: StaleUid2[] } {
  const oldEids = oldObj?.ortb2?.user?.eids || [];
  const newEids = newObj?.ortb2?.user?.eids || [];
  const maxUids = options?.maxUidsPerEid ?? DEFAULT_MAX_UIDS_PER_EID;

  const clock = Date.now();
  const now = options?.now === undefined ? clock : options.now;

  const nonOverriding = new Set(options?.nonOverridingMatchers ?? []);
  const yieldsToHeld = (eid: CachedEid): boolean => !!eid.matcher && nonOverriding.has(eid.matcher);

  // Copies are wire-clean: capped uids, and the ref pointer into the response
  // refs map is dropped since the sidecar replaces it.
  const copyOf = (eid: CachedEid): CachedEid => ({
    ...withoutLegacyRef(eid),
    uids: (eid.uids || []).slice(0, maxUids).map(stripRefPointer),
  });

  const eidMap = new Map<string, CachedEid>();
  const refs: Record<string, SourceRef> = {};

  // Every old EID is a candidate, contested sources included: the collision is
  // settled below rather than by arrival order.
  oldEids.forEach((eid) => {
    if (!eid.uids?.length || isExpired(oldObj, eid.source, clock)) return;
    eidMap.set(eid.source, copyOf(eid));
    const ref = refOf(oldObj, eid.source);
    refs[eid.source] = stampRef(ref, refTimes(ref).fetchedAt);
  });

  // New EIDs take their source, refs entry included: a source re-resolved
  // without vendor material has its stale material dropped, and one sent with
  // no uids is revoked. A first-party EID yields to a third-party one held,
  // revocation included. Between equals, a held EID fetched later stays,
  // revocation included.
  newEids.forEach((eid) => {
    if (isExpired(newObj, eid.source, clock)) return;
    const held = eidMap.get(eid.source);
    const ref = refOf(newObj, eid.source);
    const fetchedAt = refTimes(ref).fetchedAt ?? now;
    if (held && yieldsToHeld(eid) && !yieldsToHeld(held)) return;
    const outranksHeld = !!held && yieldsToHeld(held) && !yieldsToHeld(eid);
    if (held && !outranksHeld && (refs[eid.source]?.optable?.fetchedAt ?? -Infinity) > (fetchedAt ?? -Infinity)) {
      return;
    }

    if (!eid.uids?.length) {
      eidMap.delete(eid.source);
      delete refs[eid.source];
      return;
    }

    eidMap.set(eid.source, copyOf(eid));
    refs[eid.source] = stampRef(ref, fetchedAt);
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
export type { CachedEid, RefTimes, ResolvedCache, SourceRef, StaleUid2, Uid2RefData };
