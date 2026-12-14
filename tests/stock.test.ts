import { it, expect, vi, afterEach } from "vitest";
import {
  sessionOf,
  sessionAt,
  referenceFor,
  referenceStatus,
  reportedGap,
  compareReported,
} from "../src/lib/tradfi";
import { matchesStock, stockConfigured } from "../src/worker/stock";
import type { Leg, Asset } from "../src/lib/model";
afterEach(() => vi.unstubAllEnvs());
const calendar = {
  checked: Date.parse("2026-11-27T16:00:00Z"),
  sessions: ["2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01"].map(
    (date) =>
      sessionOf({
        date,
        open: "09:30",
        close: date.endsWith("27") ? "13:00" : "16:00",
      }),
  ),
};
it("handles DST, early closes, weekends and omitted holidays without synthesizing sessions", () => {
  expect(
    new Date(
      sessionOf({ date: "2026-07-01", open: "09:30", close: "16:00" }).open,
    ).toISOString(),
  ).toBe("2026-07-01T13:30:00.000Z");
  const early = calendar.sessions[1];
  expect(early.close).toBe(Date.parse("2026-11-27T18:00:00Z"));
  for (const [date, expected] of [
    ["2026-11-26", "2026-11-25"],
    ["2026-11-28", "2026-11-27"],
    ["2026-11-29", "2026-11-27"],
  ]) {
    const now = Date.parse(date + "T16:00:00Z");
    const clock = sessionAt({ ...calendar, checked: now }, now)!;
    expect(clock.active).toBeUndefined();
    expect(clock.last.date).toBe(expected);
    expect(
      referenceFor(
        {
          latestTrade: { p: 99, t: new Date(now).toISOString() },
          dailyBar: { t: "2026-11-23T05:00:00Z", c: 3 },
        },
        clock,
        now,
      ),
    ).toBeNull();
    expect(
      referenceFor(
        { prevDailyBar: { t: expected + "T05:00:00Z", c: 105 } },
        clock,
        now,
      ),
    ).toMatchObject({ kind: "IEX close", price: "105" });
  }
  expect(sessionAt(calendar, early.close)?.active).toBeUndefined();
  expect(sessionAt(calendar, early.close + 86400000)).toBeNull();
});
it("rejects a previous close during regular trading and withholds stale, skewed or delayed comparisons", () => {
  const now = calendar.checked,
    clock = sessionAt(calendar, now)!;
  const t = new Date(now).toISOString();
  expect(referenceFor({ prevDailyBar: { c: 100, t } }, clock, now)).toBeNull();
  const state = {
    instrument: "test",
    key: "test",
    checked: now,
    reference: referenceFor({ latestTrade: { t, p: 100 } }, clock, now),
  };
  const leg = {
    price: "98.01",
    at: t,
    observed: t,
    fetched: null,
    flag: false,
    interval: 120,
  } as Leg;
  expect(compareReported(leg, state, clock, now)).toMatchObject({
    status: "Current",
    premium: "-1.99",
  });
  expect(reportedGap("100.03", "100")).toBe("0.03");
  expect(
    compareReported(
      { ...leg, at: new Date(now - 310000).toISOString() },
      state,
      clock,
      now,
    ).premium,
  ).toBeNull();
  expect(
    compareReported(
      { ...leg, observed: new Date(now + 320000).toISOString() },
      { ...state, checked: now + 320000 },
      clock,
      now + 320000,
    ),
  ).toMatchObject({ status: "Delayed", premium: null });
  expect(referenceStatus(state, clock, now + 960000)).toBe("Stale");
  expect(referenceStatus(undefined, clock, now)).toBe("Unavailable");
});
it("requires provider approval, matching exchange, name and share class", () => {
  vi.stubEnv("TRADFI_ENABLED", "true");
  vi.stubEnv("TRADFI_DISPLAY_APPROVED", "false");
  expect(stockConfigured()).toBe(false);
  const a = {
    id: "sample",
    symbol: "EXM",
    name: "Example",
    listing: { security: "Example Class A Common Stock", exchange: "N" },
  } as Asset;
  const i = {
    id: "fixture",
    symbol: "EXM",
    name: "Example Inc Class A Common Stock",
    class: "us_equity",
    status: "active",
    exchange: "NYSE",
  };
  expect(matchesStock(a, i)).toBe(true);
  for (const change of [
    { name: "Example Class B" },
    { exchange: "NASDAQ" },
    { name: "Other" },
    { class: "crypto" },
    { status: "inactive" },
  ])
    expect(matchesStock(a, { ...i, ...change })).toBe(false);
});
