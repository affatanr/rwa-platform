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
