const TW_OFFSET_MS = 8 * 3600 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Deterministic UTC+8 (Asia/Taipei) date string: "YYYY-MM-DD".
 * Immune to browser local timezone and ICU locale quirks.
 */
export function getTaiwanDateString(now: Date = new Date()): string {
  const tw = new Date(now.getTime() + TW_OFFSET_MS);
  return `${tw.getUTCFullYear()}-${pad2(tw.getUTCMonth() + 1)}-${pad2(tw.getUTCDate())}`;
}

/**
 * Deterministic UTC+8 (Asia/Taipei) date string offset by N calendar days.
 */
export function getTaiwanDateDaysAgo(days: number, now: Date = new Date()): string {
  const shifted = new Date(now.getTime() - days * 86400 * 1000);
  return getTaiwanDateString(shifted);
}

/**
 * Deterministic UTC+8 (Asia/Taipei) time string: "HH:mm:ss" or "HH:mm".
 * Always uses 00..23 (never emits "24:xx").
 */
export function getTaiwanTimeString(now: Date = new Date(), withSeconds = true): string {
  const tw = new Date(now.getTime() + TW_OFFSET_MS);
  const hh = pad2(tw.getUTCHours());
  const mm = pad2(tw.getUTCMinutes());
  if (!withSeconds) return `${hh}:${mm}`;
  return `${hh}:${mm}:${pad2(tw.getUTCSeconds())}`;
}

/**
 * Converts an ISO timestamp (e.g. "2026-12-21T15:43:24.123Z") or Date into
 * deterministic Taiwan time "YYYY-MM-DD HH:mm:ss".
 */
export function formatTaiwanDateTime(raw?: string | Date | null): string {
  if (!raw) return "";
  let d: Date;
  if (raw instanceof Date) {
    d = raw;
  } else {
    const trimmed = String(raw).trim();
    if (!trimmed) return "";
    // If string is already a bare "YYYY-MM-DD HH:mm:ss" without timezone, treat as UTC if it has T,
    // otherwise parse directly; ISO strings with Z or +/-HH:MM parse unambiguously.
    d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) {
      return trimmed.slice(0, 19).replace("T", " ");
    }
  }
  if (Number.isNaN(d.getTime())) return "";
  const tw = new Date(d.getTime() + TW_OFFSET_MS);
  return (
    `${tw.getUTCFullYear()}-${pad2(tw.getUTCMonth() + 1)}-${pad2(tw.getUTCDate())} ` +
    `${pad2(tw.getUTCHours())}:${pad2(tw.getUTCMinutes())}:${pad2(tw.getUTCSeconds())}`
  );
}

/**
 * Formats an already-shifted Taiwan intraday bar timestamp (epoch seconds + 8*3600)
 * as used by `IntradayBar.ts` in lightweight-charts without double-shifting timezone.
 */
export function formatShiftedTwTimestamp(tsSeconds: number): {
  date: string;
  shortDate: string;
  time: string;
  full: string;
} {
  const dt = new Date(tsSeconds * 1000);
  const yyyy = dt.getUTCFullYear();
  const mo = pad2(dt.getUTCMonth() + 1);
  const dd = pad2(dt.getUTCDate());
  const hh = pad2(dt.getUTCHours());
  const mm = pad2(dt.getUTCMinutes());
  return {
    date: `${yyyy}-${mo}-${dd}`,
    shortDate: `${mo}/${dd}`,
    time: `${hh}:${mm}`,
    full: `${mo}/${dd} ${hh}:${mm}`,
  };
}
