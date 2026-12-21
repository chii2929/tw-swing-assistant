import { describe, expect, it } from "vitest";
import {
  formatShiftedTwTimestamp,
  formatTaiwanDateTime,
  getTaiwanDateDaysAgo,
  getTaiwanDateString,
  getTaiwanTimeString,
} from "../timeUtils";
import {
  prependCodesToOrder,
  reorderCodesList,
  sortItemsByRadarOrder,
} from "../orderSync";

describe("timeUtils (UTC+8 deterministic Taiwan clock)", () => {
  it("converts UTC ISO string to exact Taiwan time (+8h), fixing the -8h CloudSyncModal bug", () => {
    // 2026-12-21T15:43:24Z UTC === 2026-12-21 23:43:24 Asia/Taipei
    expect(formatTaiwanDateTime("2026-12-21T15:43:24.000Z")).toBe(
      "2026-12-21 23:43:24"
    );
    expect(formatTaiwanDateTime("2026-12-21T15:43:26Z")).toBe(
      "2026-12-21 23:43:26"
    );
  });

  it("handles Taiwan midnight (00:xx) without emitting 24:xx and advances date correctly", () => {
    // 2026-12-21T16:05:09Z UTC === 2026-12-22 00:05:09 Asia/Taipei
    const midnightUtc = new Date("2026-12-21T16:05:09.000Z");
    expect(formatTaiwanDateTime(midnightUtc)).toBe("2026-12-22 00:05:09");
    expect(getTaiwanDateString(midnightUtc)).toBe("2026-12-22");
    expect(getTaiwanTimeString(midnightUtc, true)).toBe("00:05:09");
    expect(getTaiwanTimeString(midnightUtc, false)).toBe("00:05");
    expect(getTaiwanDateDaysAgo(1, midnightUtc)).toBe("2026-12-21");
  });

  it("formats shifted intraday bar timestamps (+8h) without double-shifting", () => {
    // 2026-12-21 09:05 TW stored as UTC 09:05
    const ts = Math.floor(Date.UTC(2026, 11, 21, 9, 5, 0) / 1000);
    const fmt = formatShiftedTwTimestamp(ts);
    expect(fmt.date).toBe("2026-12-21");
    expect(fmt.shortDate).toBe("12/21");
    expect(fmt.time).toBe("09:05");
    expect(fmt.full).toBe("12/21 09:05");
  });
});

describe("orderSync (3-list synchronized ordering)", () => {
  it("keeps cloud list, lower watchlist cards, and live radar in exact sync after reorder", () => {
    const cloudList = [{ code: "1795" }, { code: "3564" }, { code: "4174" }];
    const watchlistCards = [{ code: "4174" }, { code: "1795" }, { code: "3564" }];
    const radarTargets = [
      { code: "3564" },
      { code: "4174" },
      { code: "1795" },
      { code: "2330" },
    ];

    // User drags 4174 to top (before 1795) in cloud list
    const nextOrder = reorderCodesList(
      [],
      ["1795", "3564", "4174"],
      "4174",
      "1795"
    );
    expect(nextOrder).toEqual(["4174", "1795", "3564"]);

    const sortedCloud = sortItemsByRadarOrder(cloudList, (x) => x.code, nextOrder);
    const sortedCards = sortItemsByRadarOrder(watchlistCards, (x) => x.code, nextOrder);
    const sortedRadar = sortItemsByRadarOrder(radarTargets, (x) => x.code, nextOrder);

    expect(sortedCloud.map((x) => x.code)).toEqual(["4174", "1795", "3564"]);
    expect(sortedCards.map((x) => x.code)).toEqual(["4174", "1795", "3564"]);
    expect(sortedRadar.map((x) => x.code)).toEqual(["4174", "1795", "3564", "2330"]);
  });

  it("promotes newly added or re-entered stock to #1 across all lists without duplicates", () => {
    const existingOrder = ["1795", "3564", "4174"];
    const withNew = prependCodesToOrder(existingOrder, ["1795", "3564", "4174"], ["2330"]);
    expect(withNew).toEqual(["2330", "1795", "3564", "4174"]);

    // Re-entering an existing code moves it to the top cleanly
    const reFocused = prependCodesToOrder(withNew, withNew, ["4174"]);
    expect(reFocused).toEqual(["4174", "2330", "1795", "3564"]);
  });
});
