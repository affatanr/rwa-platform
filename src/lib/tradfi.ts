import Decimal from "decimal.js";
import type { Asset, Leg } from "./model";
import type { StockReference, StockRow } from "./stock";
import { usable } from "./domain";
export type ReferenceInstrument = {
  stock: string;
  symbol: string;
  exchange: string;
  currency: "USD";
  feed: "iex" | "sip";
  rightsSource: string;
};
export type ReferenceQuote = {
  instrument: ReferenceInstrument;
  price: string;
  asOf: string;
  marketOpen: boolean;
  basis: "last trade";
};
export function premium(
  token: string,
  shares: string,
  quote: ReferenceQuote,
  now: number,
) {
  if (
    !quote.marketOpen ||
    now - Date.parse(quote.asOf) > 900000 ||
    Date.parse(quote.asOf) > now + 30000 ||
    !new Decimal(shares).gt(0) ||
    !new Decimal(quote.price).gt(0)
  )
    return null;
  return new Decimal(token)
    .div(shares)
    .div(quote.price)
    .minus(1)
    .times(100)
    .toString();
}
// The public scanner compares reported USD per token against USD per share.
// A verified unit ratio is a different basis, never implicitly defaulted to one.
export const reportedGap = (token: string, reference: string) =>
  new Decimal(token).div(reference).minus(1).times(100).toString();
export const displayApproved = () =>
  process.env.TRADFI_ENABLED === "true" &&
  process.env.TRADFI_DISPLAY_APPROVED === "true" &&
  process.env.TRADFI_REDISTRIBUTION_CONFIRMED === "true";
export type Session = { date: string; open: number; close: number };
export type Calendar = { sessions: Session[]; checked: number };
export type ReferenceState = {
  mappingVersion?: number;
  key: string;
  instrument: string;
  reference: StockReference | null;
  checked: number;
};
export function listingKey(a: Pick<Asset, "id" | "symbol" | "listing">) {
  return JSON.stringify([
    a.id,
    a.symbol,
    a.listing?.security,
    a.listing?.exchange,
  ]);
}
const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const tradingDate = (ms: number) => eastern.format(ms);
const easternHour = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  hour: "2-digit",
});
export function sessionOf({
  date,
  open,
  close,
}: {
  date: string;
  open: string;
  close: string;
}): Session {
  // US equity sessions never span the Sunday DST transition.
  const noon = Date.parse(date + "T16:00:00Z");
  const offset = 16 - Number(easternHour.format(noon));
  const at = (s: string) =>
    Date.parse(date + "T" + s.slice(0, 5) + ":00Z") + offset * 3600000;
  const session = { date, open: at(open), close: at(close) };
  if (!(session.close > session.open) || tradingDate(session.open) !== date)
    throw Error("Invalid calendar");
  return session;
}
export function sessionAt(calendar: Calendar | undefined, now: number) {
  if (
    !calendar ||
    now - calendar.checked > 86400000 ||
    calendar.checked > now + 30000
  )
    return null;
  const active = calendar.sessions.find((s) => s.open <= now && now < s.close);
  const last = calendar.sessions.findLast((s) => s.close <= now);
  const next = calendar.sessions.find((s) => s.open > now);
  if (!last || !next || now - last.close > 7 * 86400000) return null;
  return { active, last, next };
}
type Clock = NonNullable<ReturnType<typeof sessionAt>>;
type Bar = { t: string; c: number };
export type Snapshot = {
  latestTrade?: { t: string; p: number } | null;
  dailyBar?: Bar | null;
  prevDailyBar?: Bar | null;
};
export function referenceFor(
  s: Snapshot | undefined,
  clock: Clock,
  now: number,
): StockReference | null {
  if (clock.active) {
    const trade = s?.latestTrade,
      t = Date.parse(trade?.t ?? "");
    return trade &&
      t >= clock.active.open &&
      t < clock.active.close &&
      t <= now + 30000
      ? { kind: "IEX trade", price: String(trade.p), at: trade.t }
      : null;
  }
  const bar = [s?.dailyBar, s?.prevDailyBar].find(
    (b) => b && tradingDate(Date.parse(b.t)) === clock.last.date,
  );
  return bar
    ? {
        kind: "IEX close",
        price: String(bar.c),
        at: new Date(clock.last.close).toISOString(),
      }
    : null;
}
export function referenceStatus(
  state: ReferenceState | undefined,
  clock: Clock | null,
  now: number,
): StockRow["status"] {
  const ref = state?.reference;
  if (!state || !ref || !clock || state.checked > now + 30000)
    return "Unavailable";
  const t = Date.parse(ref.at);
  if (!clock.active)
    return ref.kind === "IEX close" &&
      t === clock.last.close &&
      state.checked >= t &&
      now - state.checked <= 86400000
      ? "Previous close"
      : "Stale";
  if (
    !Number.isFinite(t) ||
    t >= clock.active.close ||
    ref.kind !== "IEX trade" ||
    t < clock.active.open ||
    t > now + 30000 ||
    now - state.checked > 300000 ||
    now - t > 900000
  )
    return "Stale";
  return now - t > 300000 ? "Delayed" : "Current";
}
export function compareReported(
  leg: Leg,
  state: ReferenceState | undefined,
  clock: Clock | null,
  now: number,
) {
  const reference = state?.reference ?? null;
  let status = referenceStatus(state, clock, now);
  if (
    reference &&
    (!usable(leg, now) ||
      (status === "Current" &&
        Math.abs(Date.parse(leg.at) - Date.parse(reference.at)) > 300000))
  )
    status = "Stale";
  const premium =
    reference && (status === "Current" || status === "Previous close")
      ? reportedGap(leg.price, reference.price)
      : null;
  return { reference, status, premium };
}
