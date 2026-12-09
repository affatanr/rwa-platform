import Decimal from "decimal.js";
export function estimate(
  spread: string,
  capital: string,
  percent: string,
  fixed: string,
) {
  if (
    ![capital, percent, fixed, spread].every(
      (s) => s.trim() !== "" && s.length <= 64 && Number.isFinite(Number(s)),
    )
  )
    return null;
  const c = new Decimal(capital),
    p = new Decimal(percent),
    f = new Decimal(fixed);
  if (!c.gt(0) || p.lt(0) || f.lt(0)) return null;
  const usd = c.times(new Decimal(spread).minus(p)).div(100).minus(f);
  return {
    gross: c.times(spread).div(100).toString(),
    costs: c.times(p).div(100).plus(f).toString(),
    usd: usd.toString(),
    pct: usd.div(c).times(100).toString(),
  };
}
export function money(v: string | number | null | undefined, compact = false) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: compact ? "compact" : "standard",
    maximumFractionDigits: compact ? 2 : Math.abs(Number(v)) < 1 ? 6 : 2,
  }).format(Number(v));
}
export function pct(v: string | number | null | undefined) {
  return v == null
    ? "—"
    : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%";
}
