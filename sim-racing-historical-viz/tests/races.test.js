import { describe, it, expect } from "vitest";

// views-races.js expects a couple of globals defined by other script files at
// runtime (uniqueList from data.js, seriesColor from app.js). Provide them.
globalThis.uniqueList = (arr) => Array.from(new Set(arr));
globalThis.seriesColor = (i) => `color-${i}`;

const races = require("../scripts/views-races.js");
const {
  isValidLap, fmtLap, describeDelta,
  raceSeasonKey, sortedRaceSeasonIds, collectSeasonRaces, seasonDriverList,
  buildBattleSeries, laneTicks, computeResultRows, computeContactRows,
  computePaceRows, computeOvertakeTallies, computeQualGaps,
  computeHeadToHead, computeH2HQualRows, computeH2HRaceRows, overtakesMadeBy,
  computeCrashMatrix,
  medianOf, cleanLapPool, lapDeviation, fmtDeviation, computeGridToFlagRows,
} = races;

// ---- lap value helpers ----

describe("isValidLap", () => {
  it("accepts realistic lap times", () => {
    expect(isValidLap(134001)).toBe(true);
    expect(isValidLap(58204)).toBe(true);
  });
  it("rejects zero, negatives, non-numbers, and absurd outliers", () => {
    expect(isValidLap(0)).toBe(false);
    expect(isValidLap(-5)).toBe(false);
    expect(isValidLap(600001)).toBe(false);
    expect(isValidLap(null)).toBe(false);
    expect(isValidLap("134001")).toBe(false);
    expect(isValidLap(Infinity)).toBe(false);
  });
});

describe("fmtLap", () => {
  it("formats sub-minute and over-minute laps", () => {
    expect(fmtLap(134001)).toBe("2:14.001");
    expect(fmtLap(58204)).toBe("58.204");
    expect(fmtLap(60000)).toBe("1:00.000");
  });
  it("returns a dash for invalid input", () => {
    expect(fmtLap(0)).toBe("—");
    expect(fmtLap(null)).toBe("—");
  });
});

describe("raceSeasonKey / sortedRaceSeasonIds", () => {
  it("sorts numerically with suffix ordering", () => {
    const index = { seasons: { S18b: {}, S4: {}, S18a: {}, S10: {} } };
    expect(sortedRaceSeasonIds(index)).toEqual(["S4", "S10", "S18a", "S18b"]);
  });
});

const fixtureSeason = {
  season: "S99",
  events: [
    {
      eventId: "e2", venue: "Sonoma", venueOrder: 2, date: "2024-02-01",
      qualifying: { qual1: { times: { A: { bestMs: 91000 }, B: { bestMs: 91500 }, C: { bestMs: 90000 } } } },
      races: {
        "1": {
          grid: ["C", "A", "B"],
          gridConfidence: "high",
          result: [
            { driver: "C", position: 1, bestLapMs: 90000 },
            { driver: "A", position: 2, bestLapMs: 90500 },
            { driver: "B", position: 3, bestLapMs: 92000 },
          ],
          positions: { C: [1, 1], A: [2, 2], B: [3, 3] },
          laps: { C: [95000, 90000], A: [96000, 90500], B: [97000, 92000] },
          pace: { C: { avgMs: 92500, bestMs: 90000, lapsUsed: 2 }, A: { avgMs: 93250, bestMs: 90500, lapsUsed: 2 }, B: { avgMs: 94500, bestMs: 92000, lapsUsed: 2 } },
          overtakes: [
            { lap: 1, driver: "A", passed: "B" },
            { lap: 2, driver: "C", passed: "A" },
            { lap: 2, driver: "A", passed: "C" },
          ],
          contacts: [
            { driver1: "A", driver2: "B", impactSpeed: 12 },
            { driver1: "A", driver2: "C", impactSpeed: 5 },
          ],
        },
      },
    },
    {
      eventId: "e1", venue: "Monza", venueOrder: 1, date: "2024-01-01",
      qualifying: {},
      races: {
        "1": {
          grid: ["A", "B"], gridConfidence: "high",
          result: [{ driver: "A", position: 1, bestLapMs: 88000 }, { driver: "B", position: 2, bestLapMs: 89000 }],
          positions: { A: [1], B: [2] },
          laps: { A: [88000], B: [89000] },
          pace: { A: { avgMs: 88000 }, B: { avgMs: 89000 } },
          overtakes: [],
        },
      },
    },
  ],
};

describe("collectSeasonRaces", () => {
  it("flattens events in venueOrder then race number", () => {
    const races = collectSeasonRaces(fixtureSeason);
    expect(races.map((r) => `${r.venue}#${r.raceId}`)).toEqual(["Monza#1", "Sonoma#1"]);
  });
});

describe("seasonDriverList", () => {
  it("returns sorted unique drivers across every race", () => {
    expect(seasonDriverList(fixtureSeason)).toEqual(["A", "B", "C"]);
  });
});

// ---- per-race computations ----

describe("buildBattleSeries", () => {
  it("prepends the grid slot as lap 0", () => {
    const race = fixtureSeason.events[0].races["1"];
    const battle = buildBattleSeries(race);
    const c = battle.series.find((s) => s.driver === "C");
    expect(c.points[0]).toEqual({ lap: 0, position: 1 });
    expect(battle.maxLaps).toBe(2);
    expect(battle.driverCount).toBe(3);
  });
});

describe("laneTicks", () => {
  it("always includes grid (0) and the final lap", () => {
    const ticks = laneTicks(12);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBe(12);
  });
});

describe("computePaceRows", () => {
  it("ranks by average pace and derives spread + gap", () => {
    const rows = computePaceRows(fixtureSeason.events[0].races["1"]);
    expect(rows[0].driver).toBe("C");
    expect(rows[0].rank).toBe(1);
    expect(rows[0].gapMs).toBe(0);
    expect(rows[1].gapMs).toBe(750);
    // Lap 1 (95000) is not part of the counted pool, so the one remaining lap
    // is both best and slowest. This previously read 5000 because the slowest
    // lap was taken from the raw list while the best came from the clean one.
    expect(rows[0].spreadMs).toBe(0);
  });
});

// Enough laps per driver to exercise the clean-lap pool and the deviation
// stats. Steady laps within a tenth; Scrappy swings by three seconds. Both
// have a slow lap 1, and Scrappy also has an off-track lap far over 120% of
// their median — neither should reach the counted pool.
const paceRace = {
  grid: ["Steady", "Scrappy"],
  result: [
    { driver: "Steady", position: 1, bestLapMs: 90000 },
    { driver: "Scrappy", position: 2, bestLapMs: 90000 },
  ],
  laps: {
    Steady: [120000, 90000, 90100, 90200],
    Scrappy: [120000, 90000, 93000, 96000, 200000],
  },
  pace: {},
};

describe("cleanLapPool", () => {
  it("drops lap 1 and laps slower than 120% of the median", () => {
    expect(cleanLapPool(paceRace.laps.Steady)).toEqual([90000, 90100, 90200]);
    expect(cleanLapPool(paceRace.laps.Scrappy)).toEqual([90000, 93000, 96000]);
  });
  it("returns nothing when there is no lap beyond the first", () => {
    expect(cleanLapPool([95000])).toEqual([]);
    expect(cleanLapPool([])).toEqual([]);
    expect(cleanLapPool(undefined)).toEqual([]);
  });
  it("ignores invalid lap values", () => {
    expect(cleanLapPool([120000, 90000, 0, 90100])).toEqual([90000, 90100]);
  });
});

describe("medianOf", () => {
  it("averages the middle pair on even-length input", () => {
    expect(medianOf([1, 2, 3, 4])).toBe(2.5);
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([])).toBe(null);
  });
});

describe("lapDeviation", () => {
  it("measures how far laps sit from their own average", () => {
    const steady = lapDeviation([90000, 90100, 90200]);
    expect(Math.round(steady.stdevMs)).toBe(82);
    expect(steady.cvPct).toBeCloseTo(0.0906, 3);
    const scrappy = lapDeviation([90000, 93000, 96000]);
    expect(Math.round(scrappy.stdevMs)).toBe(2449);
  });
  it("is null when there are fewer than two laps to compare", () => {
    expect(lapDeviation([90000])).toEqual({ stdevMs: null, cvPct: null });
    expect(lapDeviation([])).toEqual({ stdevMs: null, cvPct: null });
  });
});

describe("computePaceRows deviation", () => {
  const rows = computePaceRows(paceRace);
  it("reports deviation from each driver's own average", () => {
    expect(rows.map((r) => r.driver)).toEqual(["Steady", "Scrappy"]);
    expect(rows[0].stdevMs).toBe(82);
    expect(rows[1].stdevMs).toBe(2449);
  });
  it("keeps spread on the same counted laps as best and average", () => {
    expect(rows[0].spreadMs).toBe(200); // excludes the 120000 opening lap
    expect(rows[1].spreadMs).toBe(6000); // excludes the 200000 off-track lap
  });
  it("separates drivers that a raw best-to-slowest spread would not", () => {
    // The whole point of the column: same best lap, very different consistency.
    expect(rows[0].bestMs).toBe(rows[1].bestMs);
    expect(rows[1].stdevMs).toBeGreaterThan(rows[0].stdevMs * 10);
  });
});

describe("computePaceRows fastest-lap merge", () => {
  // The Fastest Laps tab used the official result best lap and listed drivers
  // who set a lap but never enough of them to average. Folding that tab into
  // the pace table must not drop either behaviour.
  const race = {
    result: [
      { driver: "Full", position: 1, bestLapMs: 89000 },
      { driver: "OneLap", position: 2, bestLapMs: 87000 },
    ],
    laps: { Full: [120000, 90000, 90100, 90200], OneLap: [87000] },
    pace: {},
  };
  const rows = computePaceRows(race);

  it("keeps drivers with too few laps to average", () => {
    const one = rows.find((r) => r.driver === "OneLap");
    expect(one).toBeDefined();
    expect(one.bestMs).toBe(87000);
    expect(one.avgMs).toBe(null);
    expect(one.stdevMs).toBe(null);
  });

  it("reports the outright best lap, not the clean-pool minimum", () => {
    // 120000 and 87000 are both outside their driver's pace pool, but they are
    // still the quickest laps those drivers set.
    expect(rows.find((r) => r.driver === "Full").bestMs).toBe(89000);
    expect(rows.find((r) => r.driver === "OneLap").bestMs).toBe(87000);
  });

  it("ranks only drivers with an average, sorting the rest last", () => {
    expect(rows[0].driver).toBe("Full");
    expect(rows[0].rank).toBe(1);
    expect(rows[rows.length - 1].driver).toBe("OneLap");
    expect(rows[rows.length - 1].rank).toBe(null);
    expect(rows[rows.length - 1].gapMs).toBe(null);
  });
});

describe("computePaceRows leader flags", () => {
  it("flags the fastest lap, best average and lowest deviation separately", () => {
    const rows = computePaceRows({
      result: [
        { driver: "Quick", position: 1, bestLapMs: 89000 },
        { driver: "Steady", position: 2, bestLapMs: 90000 },
      ],
      // Quick sets the outright best lap and the best average; Steady is the
      // more consistent of the two, so the crowns must split across drivers.
      laps: {
        Quick: [120000, 89000, 90000, 91000],
        Steady: [120000, 90000, 90050, 90100],
      },
      pace: {},
    });
    const quick = rows.find((r) => r.driver === "Quick");
    const steady = rows.find((r) => r.driver === "Steady");
    expect(quick.isFastestLap).toBe(true);
    expect(quick.isBestAvg).toBe(true);
    expect(quick.isLowestDev).toBe(false);
    expect(steady.isLowestDev).toBe(true);
    expect(steady.isFastestLap).toBe(false);
  });

  it("withholds the deviation crown from a driver with too few counted laps", () => {
    const rows = computePaceRows({
      result: [
        { driver: "TwoLap", position: 1, bestLapMs: 90000 },
        { driver: "FullRun", position: 2, bestLapMs: 90000 },
      ],
      // TwoLap's two laps are identical, giving a deviation of zero off a
      // sample too small to mean anything.
      laps: {
        TwoLap: [120000, 90000, 90000],
        FullRun: [120000, 90000, 90050, 90100, 90150],
      },
      pace: {},
    });
    const two = rows.find((r) => r.driver === "TwoLap");
    const full = rows.find((r) => r.driver === "FullRun");
    expect(two.stdevMs).toBe(0);
    expect(two.isLowestDev).toBe(false);
    expect(full.isLowestDev).toBe(true);
  });

  it("flags every driver tied for a lead", () => {
    const rows = computePaceRows({
      result: [
        { driver: "A", position: 1, bestLapMs: 90000 },
        { driver: "B", position: 2, bestLapMs: 90000 },
      ],
      laps: { A: [120000, 90000, 90500], B: [120000, 90000, 90500] },
      pace: {},
    });
    expect(rows.every((r) => r.isFastestLap)).toBe(true);
  });
});

describe("computeResultRows", () => {
  const race = {
    grid: ["C", "B", "A"],
    result: [
      { driver: "A", position: 1, bestLapMs: 90000 },
      { driver: "B", position: 2, bestLapMs: 91000 },
      { driver: "C", position: 3, bestLapMs: 92000 },
    ],
    laps: { A: [95000, 90000], B: [96000, 91000], C: [97000, 92000] },
    qualVsRace: { A: { qualPosition: 1, finishPosition: 1, delta: 0 } },
  };
  const rows = computeResultRows(race);

  it("orders by finishing position and folds in start, movement and best lap", () => {
    expect(rows.map((r) => r.driver)).toEqual(["A", "B", "C"]);
    expect(rows[0]).toMatchObject({ position: 1, startPos: 3, moved: 2, qualPos: 1, bestMs: 90000, lapsDone: 2 });
    expect(rows[2]).toMatchObject({ position: 3, startPos: 1, moved: -2 });
  });

  it("falls back to the quickest recorded lap when no official best exists", () => {
    const noBest = computeResultRows({
      grid: ["X"],
      result: [{ driver: "X", position: 1 }],
      laps: { X: [95000, 90500] },
    });
    expect(noBest[0].bestMs).toBe(90500);
  });
});

describe("computeContactRows", () => {
  it("sorts hardest impact first and tolerates missing fields", () => {
    const rows = computeContactRows({
      contacts: [
        { driver1: "A", driver2: "B", impactSpeed: 12.5, lap: 3 },
        { driver1: "C", driver2: "D", impactSpeed: 90.2 },
        { driver1: "E" },
      ],
    });
    expect(rows.map((r) => r.impactSpeed)).toEqual([90.2, 12.5, null]);
    expect(rows[1].lap).toBe(3);
    expect(rows[0].lap).toBe(null);
    expect(rows[2].driver2).toBe("—");
  });
  it("returns nothing when a race logged no contacts", () => {
    expect(computeContactRows({})).toEqual([]);
  });
});

describe("computeGridToFlagRows", () => {
  const race = {
    grid: ["C", "B", "A", "Ghost"],
    result: [
      { driver: "A", position: 1 },
      { driver: "B", position: 2 },
      { driver: "C", position: 3 },
      { driver: "D", position: 4 },
    ],
    qualVsRace: {
      A: { qualPosition: 1, finishPosition: 1, delta: 0 },
      B: { qualPosition: 2, finishPosition: 2, delta: 0 },
      C: { qualPosition: 3, finishPosition: 3, delta: 0 },
    },
  };
  const rows = computeGridToFlagRows(race);

  it("measures movement from the actual starting slot, biggest gain first", () => {
    expect(rows.map((r) => r.driver)).toEqual(["A", "B", "C", "D"]);
    expect(rows[0]).toMatchObject({ startPos: 3, finishPos: 1, moved: 2 });
    expect(rows[1].moved).toBe(0);
    expect(rows[2]).toMatchObject({ startPos: 1, finishPos: 3, moved: -2 });
  });

  it("keeps the qualifying slot alongside so reversed grids stay readable", () => {
    // A started 3rd but qualified 1st: gained 2 on track, lost nothing to the
    // field they had already beaten. qualVsRace alone would report delta 0.
    expect(rows[0].qualPos).toBe(1);
    expect(rows[0].qualDelta).toBe(0);
    expect(rows[0].moved).toBe(2);
  });

  it("sorts drivers with no recorded start last instead of ahead of losses", () => {
    const d = rows.find((r) => r.driver === "D");
    expect(d.startPos).toBe(null);
    expect(d.moved).toBe(null);
    expect(rows[rows.length - 1].driver).toBe("D");
  });

  it("omits grid entries that never appear in the result", () => {
    expect(rows.some((r) => r.driver === "Ghost")).toBe(false);
  });
});

describe("computeOvertakeTallies", () => {
  it("counts passes made and suffered per driver", () => {
    const rows = computeOvertakeTallies(fixtureSeason.events[0].races["1"]);
    const a = rows.find((r) => r.driver === "A");
    expect(a.made).toBe(2);
    expect(a.suffered).toBe(1);
    expect(a.net).toBe(1);
    const b = rows.find((r) => r.driver === "B");
    expect(b.made).toBe(0);
    expect(b.suffered).toBe(1);
  });
});

describe("computeQualGaps", () => {
  it("sorts by best qual lap with gap to pole", () => {
    const rows = computeQualGaps(fixtureSeason.events[0].qualifying.qual1);
    expect(rows.map((r) => r.driver)).toEqual(["C", "A", "B"]);
    expect(rows[0].gapMs).toBe(0);
    expect(rows[1].gapMs).toBe(1000);
  });
});

describe("computeHeadToHead", () => {
  it("tallies shared races, finishes, wins, pace, and overtakes", () => {
    const h2h = computeHeadToHead(fixtureSeason, "A", "B");
    expect(h2h.together).toBe(2); // both raced Monza and Sonoma
    expect(h2h.aAhead).toBe(2);
    expect(h2h.bAhead).toBe(0);
    expect(h2h.aWins).toBe(1); // Monza
    expect(h2h.bWins).toBe(0);
    expect(h2h.aBestLap).toBe(88000);
    expect(h2h.races.length).toBe(2);
    expect(h2h.aTotalOt).toBe(2); // A made 2 passes in Sonoma R1
    expect(h2h.bTotalOt).toBe(0);
    expect(h2h.aOutqual).toBe(1); // A faster than B in Sonoma qual
    expect(h2h.bOutqual).toBe(0);
  });

  it("averages lap deviation as a share of pace so venues weigh equally", () => {
    const season = {
      season: "S98",
      events: [
        {
          eventId: "e1", venue: "Short", venueOrder: 1,
          qualifying: {},
          races: {
            "1": {
              result: [{ driver: "A", position: 1 }, { driver: "B", position: 2 }],
              // Same absolute scatter at both venues, but the second venue's
              // laps are ~4x longer, so a raw millisecond average would let
              // the long track dominate. As a share of pace, A stays at 1%.
              laps: { A: [99000, 49500, 50500], B: [99000, 50000, 50000] },
              pace: {},
              overtakes: [],
            },
          },
        },
        {
          eventId: "e2", venue: "Long", venueOrder: 2,
          qualifying: {},
          races: {
            "1": {
              result: [{ driver: "A", position: 1 }, { driver: "B", position: 2 }],
              laps: { A: [400000, 198000, 202000], B: [400000, 200000, 200000] },
              pace: {},
              overtakes: [],
            },
          },
        },
      ],
    };
    const h2h = computeHeadToHead(season, "A", "B");
    expect(h2h.aAvgDevPct).toBeCloseTo(1, 5); // 1% at both venues
    expect(h2h.bAvgDevPct).toBe(0); // metronomic
    expect(h2h.aDevRaces).toBe(2);
  });

  it("leaves average deviation null when no race has enough laps", () => {
    const h2h = computeHeadToHead(fixtureSeason, "A", "B");
    expect(h2h.aAvgDevPct).toBe(null);
  });
});

describe("overtakesMadeBy", () => {
  it("counts only passes made by the driver", () => {
    const race = fixtureSeason.events[0].races["1"];
    expect(overtakesMadeBy(race, "A")).toBe(2);
    expect(overtakesMadeBy(race, "B")).toBe(0);
    expect(overtakesMadeBy(race, "C")).toBe(1);
  });
});

describe("computeH2HQualRows", () => {
  it("returns one row per quali session with a signed delta", () => {
    const rows = computeH2HQualRows(fixtureSeason, "A", "B");
    expect(rows.length).toBe(1); // only Sonoma had qualifying
    expect(rows[0].aMs).toBe(91000);
    expect(rows[0].bMs).toBe(91500);
    expect(rows[0].deltaMs).toBe(-500); // A faster
  });
});

describe("computeH2HRaceRows", () => {
  it("returns per-race FL gap, pace delta, and overtakes for shared races", () => {
    const rows = computeH2HRaceRows(fixtureSeason, "A", "B");
    expect(rows.length).toBe(2); // both raced Monza + Sonoma
    const sonoma = rows.find((r) => r.race.includes("Sonoma"));
    expect(sonoma.flDeltaMs).toBe(-1500); // A best 90500 vs B 92000
    expect(sonoma.aPace).toBe(93250);
    expect(sonoma.bPace).toBe(94500);
    expect(sonoma.paceDeltaMs).toBe(-1250); // A 93250 vs B 94500
    expect(sonoma.aOt).toBe(2);
    expect(sonoma.bOt).toBe(0);
  });
});

describe("describeDelta", () => {
  it("names the faster driver and the gap", () => {
    expect(describeDelta(null, "Josie", "Toby")).toEqual({ text: "—", side: null });
    expect(describeDelta(0, "Josie", "Toby")).toEqual({ text: "even", side: null });
    expect(describeDelta(-500, "Josie", "Toby")).toEqual({ text: "Josie by 0.500s", side: "first" });
    expect(describeDelta(1250, "Josie", "Toby")).toEqual({ text: "Toby by 1.250s", side: "second" });
  });
});

describe("computeCrashMatrix", () => {
  it("counts contact involvement per driver per race and totals", () => {
    const model = computeCrashMatrix(fixtureSeason);
    expect(model.totalContacts).toBe(2); // both in Sonoma R1
    const a = model.rows.find((r) => r.driver === "A");
    expect(a.total).toBe(2); // A in both contacts
    const b = model.rows.find((r) => r.driver === "B");
    expect(b.total).toBe(1);
    // Monza had no contacts, so only Sonoma's column carries counts.
    const sonomaCol = model.cols.find((c) => c.venue === "Sonoma").key;
    expect(a[sonomaCol]).toBe(2);
    expect(model.max).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Multi-class seasons
// ---------------------------------------------------------------------------

const { classCtx, rowClass, classRank, groupByClass, slugifyClass,
        resultColumns, paceColumns, contactColumns } = races;

// Shaped like S14 Sachsenring: two GT3s sweep the front, two street cars trail
// by a huge margin. Overall positions run 1-4; class positions run 1-2 twice.
const multiClassSeason = {
  season: "S14",
  classes: {
    championship: "split",
    order: ["GT3", "Street"],
    drivers: { Josie: "GT3", Lee: "GT3", Toby: "Street", Joyce: "Street" },
  },
  events: [{
    eventId: "e1", venue: "Sachsenring", venueOrder: 1, date: "2025-04-22",
    qualifying: {},
    races: {
      1: {
        grid: ["Josie", "Lee", "Toby", "Joyce"],
        result: [
          { driver: "Josie", driverKey: "Josie", position: 1, classPosition: 1, bestLapMs: 79000 },
          { driver: "Lee", driverKey: "Lee", position: 2, classPosition: 2, bestLapMs: 79500 },
          { driver: "Toby", driverKey: "Toby", position: 3, classPosition: 1, bestLapMs: 98000 },
          { driver: "Joyce", driverKey: "Joyce", position: 4, classPosition: 2, bestLapMs: 101000 },
        ],
        laps: {
          Josie: [130000, 79000, 79100, 79200],
          Lee: [130000, 79500, 79800, 80100],
          Toby: [150000, 98000, 98100, 98200],
          Joyce: [150000, 101000, 103000, 105000],
        },
        pace: {},
        contacts: [
          { driver1: "Josie", driver2: "Lee", impactSpeed: 40 },
          { driver1: "Toby", driver2: "Josie", impactSpeed: 90 },
        ],
      },
    },
  }],
};

const singleClassSeason = { season: "S20", events: [] };

describe("classCtx", () => {
  it("reports single-class when the season declares no classes", () => {
    const ctx = classCtx(singleClassSeason);
    expect(ctx.isMulti).toBe(false);
    expect(ctx.classOf("Josie")).toBe("");
  });

  it("reads championship mode, order and driver classes", () => {
    const ctx = classCtx(multiClassSeason);
    expect(ctx.isMulti).toBe(true);
    expect(ctx.championship).toBe("split");
    expect(ctx.order).toEqual(["GT3", "Street"]);
    expect(ctx.classOf("Toby")).toBe("Street");
  });

  it("treats a one-class declaration as single-class", () => {
    expect(classCtx({ classes: { order: ["GT3"], drivers: {} } }).isMulti).toBe(false);
  });

  it("survives a missing or malformed season object", () => {
    expect(classCtx(undefined).isMulti).toBe(false);
    expect(classCtx({ classes: {} }).isMulti).toBe(false);
  });
});

describe("rowClass / classRank / slugifyClass", () => {
  it("prefers driverKey over the display name", () => {
    const ctx = classCtx(multiClassSeason);
    expect(rowClass(ctx, { driverKey: "Toby", driver: "Someone Else" })).toBe("Street");
    expect(rowClass(ctx, { driver: "Lee" })).toBe("GT3");
  });

  it("ranks declared classes in order and sorts unknowns last", () => {
    const ctx = classCtx(multiClassSeason);
    expect(classRank(ctx, "GT3")).toBe(0);
    expect(classRank(ctx, "Street")).toBe(1);
    expect(classRank(ctx, "Mystery")).toBe(2);
  });

  it("slugifies class names for CSS", () => {
    expect(slugifyClass("GT3")).toBe("gt3");
    expect(slugifyClass("Street Cars")).toBe("street-cars");
  });
});

describe("groupByClass", () => {
  it("returns one unnamed group on a single-class season", () => {
    const groups = groupByClass(classCtx(singleClassSeason), [{ x: 1 }, { x: 2 }], () => "GT3");
    expect(groups).toHaveLength(1);
    expect(groups[0].className).toBe("");
    expect(groups[0].rows).toHaveLength(2);
  });

  it("groups in declared class order, preserving row order inside a group", () => {
    const ctx = classCtx(multiClassSeason);
    const rows = [
      { d: "Toby", c: "Street" }, { d: "Josie", c: "GT3" },
      { d: "Joyce", c: "Street" }, { d: "Lee", c: "GT3" },
    ];
    const groups = groupByClass(ctx, rows, (r) => r.c);
    expect(groups.map((g) => g.className)).toEqual(["GT3", "Street"]);
    expect(groups[0].rows.map((r) => r.d)).toEqual(["Josie", "Lee"]);
    expect(groups[1].rows.map((r) => r.d)).toEqual(["Toby", "Joyce"]);
  });
});

describe("computePaceRows — multi-class scoping", () => {
  const race = multiClassSeason.events[0].races["1"];

  it("ranks and gaps within class, not against the overall leader", () => {
    const rows = computePaceRows(race, multiClassSeason);
    const by = Object.fromEntries(rows.map((r) => [r.driver, r]));
    // Both class leaders are rank 1 with a zero gap, despite Toby being ~19s
    // a lap slower than Josie. Scoring him against Josie would be meaningless.
    expect(by.Josie.rank).toBe(1);
    expect(by.Josie.gapMs).toBe(0);
    expect(by.Toby.rank).toBe(1);
    expect(by.Toby.gapMs).toBe(0);
    expect(by.Lee.rank).toBe(2);
    expect(by.Joyce.rank).toBe(2);
    expect(by.Joyce.gapMs).toBeGreaterThan(0);
  });

  it("awards column leaders per class", () => {
    const rows = computePaceRows(race, multiClassSeason);
    const by = Object.fromEntries(rows.map((r) => [r.driver, r]));
    expect(by.Josie.isFastestLap).toBe(true);
    expect(by.Toby.isFastestLap).toBe(true); // fastest Street car, not fastest overall
    expect(by.Lee.isFastestLap).toBe(false);
    expect(by.Joyce.isFastestLap).toBe(false);
  });

  it("keeps classes contiguous in declared order", () => {
    const rows = computePaceRows(race, multiClassSeason);
    expect(rows.map((r) => r.className)).toEqual(["GT3", "GT3", "Street", "Street"]);
  });

  it("falls back to whole-field ranking without a season argument", () => {
    const rows = computePaceRows(race);
    expect(rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(rows.filter((r) => r.isFastestLap)).toHaveLength(1);
  });
});

describe("computeResultRows — class position", () => {
  it("carries overall position, class position and class name", () => {
    const rows = computeResultRows(multiClassSeason.events[0].races["1"], multiClassSeason);
    const toby = rows.find((r) => r.driver === "Toby");
    expect(toby.position).toBe(3);        // overall
    expect(toby.classPosition).toBe(1);   // first Street car
    expect(toby.className).toBe("Street");
  });

  it("leaves class fields empty on a single-class season", () => {
    const rows = computeResultRows(multiClassSeason.events[0].races["1"], singleClassSeason);
    expect(rows[0].className).toBe("");
  });
});

describe("computeContactRows — cross-class flag", () => {
  const race = multiClassSeason.events[0].races["1"];

  it("flags contacts between different classes", () => {
    const rows = computeContactRows(race, multiClassSeason);
    const gt3Only = rows.find((r) => r.driver1 === "Josie" && r.driver2 === "Lee");
    const mixed = rows.find((r) => r.driver1 === "Toby");
    expect(gt3Only.isCrossClass).toBe(false);
    expect(mixed.isCrossClass).toBe(true);
    expect(mixed.class1).toBe("Street");
    expect(mixed.class2).toBe("GT3");
  });

  it("never flags cross-class when a class is unknown", () => {
    const rows = computeContactRows(race, singleClassSeason);
    expect(rows.every((r) => r.isCrossClass === false)).toBe(true);
  });

  it("still sorts hardest first", () => {
    const rows = computeContactRows(race, multiClassSeason);
    expect(rows[0].impactSpeed).toBe(90);
  });
});

describe("class-aware columns", () => {
  it("adds class columns only on a multi-class season", () => {
    const multi = classCtx(multiClassSeason);
    const single = classCtx(singleClassSeason);
    expect(resultColumns(single).map((c) => c.key)).not.toContain("className");
    expect(resultColumns(multi).map((c) => c.key)).toContain("classPosition");
    expect(paceColumns(single).map((c) => c.key)).not.toContain("className");
    expect(paceColumns(multi).map((c) => c.key)).toContain("className");
    expect(contactColumns(single).map((c) => c.key)).not.toContain("isCrossClass");
    expect(contactColumns(multi).map((c) => c.key)).toContain("isCrossClass");
  });

  it("sorts the class column by declared order rather than alphabetically", () => {
    const ctx = classCtx(multiClassSeason);
    const col = paceColumns(ctx).find((c) => c.key === "className");
    // Alphabetically "GT3" < "Street" here, so use a case where they differ.
    expect(col.sortValue({ className: "GT3" })).toBe(0);
    expect(col.sortValue({ className: "Street" })).toBe(1);
  });
});

describe("buildRaceNotes", () => {
  globalThis.escapeHtml = globalThis.escapeHtml || ((s) => String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
  const { buildRaceNotes } = races;

  it("shows each league note for the race, escaped", () => {
    const html = buildRaceNotes({ notes: [{ text: "James asked that his win be <forfeited>.", drivers: ["James"] }] });
    expect(html).toContain('class="race-note');
    expect(html).toContain("James asked that his win be &lt;forfeited&gt;.");
  });

  it("is empty when the race has no notes", () => {
    expect(buildRaceNotes({})).toBe("");
    expect(buildRaceNotes(null)).toBe("");
    expect(buildRaceNotes({ notes: [{ text: "" }] })).toBe("");
  });
});
