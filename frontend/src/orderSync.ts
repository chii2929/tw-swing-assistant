/**
 * Single source of truth for ordering stocks identically across:
 *   1. StockDoctorPanel top Cloud Schedule list (`orderedCloudUpdates`)
 *   2. StockDoctorPanel bottom Watchlist / Holdings cards (`orderedWatchlist`)
 *   3. LiveRadarPanel intraday monitor (`unifiedTargets`)
 */

export function normalizeCode(raw: string): string {
  return String(raw || "").trim().toUpperCase();
}

export function dedupeCodes(codes: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of codes) {
    const c = normalizeCode(raw);
    if (!c || seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  return out;
}

/**
 * Sorts items according to `radarOrder`. Items present in `radarOrder` come first
 * in exact `radarOrder` sequence; items not yet in `radarOrder` preserve their
 * relative order (or use `fallbackCompare` if provided).
 */
export function sortItemsByRadarOrder<T>(
  items: T[],
  getCode: (item: T) => string,
  radarOrder: string[],
  fallbackCompare?: (a: T, b: T) => number
): T[] {
  if (!items.length) return [];
  const rankMap = new Map<string, number>();
  radarOrder.forEach((raw, idx) => {
    const c = normalizeCode(raw);
    if (c && !rankMap.has(c)) rankMap.set(c, idx);
  });

  if (rankMap.size === 0) {
    return fallbackCompare ? [...items].sort(fallbackCompare) : [...items];
  }

  return items
    .map((item, origIdx) => ({
      item,
      origIdx,
      rank: rankMap.get(normalizeCode(getCode(item))) ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (fallbackCompare) {
        const cmp = fallbackCompare(a.item, b.item);
        if (cmp !== 0) return cmp;
      }
      return a.origIdx - b.origIdx;
    })
    .map((entry) => entry.item);
}

/**
 * Moves `fromCode` to the position of `toCode` across the merged canonical code list,
 * returning the updated `radarOrder` array.
 */
export function reorderCodesList(
  currentOrder: string[],
  visibleCodes: string[],
  fromCode: string,
  toCode: string
): string[] {
  const f = normalizeCode(fromCode);
  const t = normalizeCode(toCode);
  const base = dedupeCodes([...currentOrder, ...visibleCodes]);
  if (!f || !t || f === t) return base;
  const fi = base.indexOf(f);
  const ti = base.indexOf(t);
  if (fi < 0 || ti < 0) return base;
  const next = [...base];
  const [moved] = next.splice(fi, 1);
  next.splice(ti, 0, moved);
  return next;
}

/**
 * Prepends one or more newly added / re-focused codes to the top of `radarOrder`,
 * preserving the existing order of all remaining codes so all 3 views stay in sync.
 */
export function prependCodesToOrder(
  currentOrder: string[],
  fallbackVisibleCodes: string[],
  codesToPrepend: string[]
): string[] {
  const front = dedupeCodes(codesToPrepend);
  const frontSet = new Set(front);
  const rest = dedupeCodes([...currentOrder, ...fallbackVisibleCodes]).filter(
    (c) => !frontSet.has(c)
  );
  return [...front, ...rest];
}
