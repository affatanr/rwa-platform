import type { Token } from "../lib/model";
// Populate only from recorded issuer terms for equivalent economic rights.
// Corporate actions, reinvestment or rebasing require a new dated review.
export type UnitReview = {
  coin: string;
  mint: string;
  stock: string;
  unit: NonNullable<Token["unit"]>;
  expires: string;
};
export function applyUnits(
  stock: string,
  tokens: Token[],
  reviews: readonly UnitReview[],
  now = Date.now(),
): Token[] {
  return tokens.map((t) => {
    const r = reviews.find(
      (r) =>
        r.stock === stock &&
        r.coin === t.id &&
        r.mint === t.mint &&
        r.unit.rights &&
        +r.unit.shares > 0 &&
        r.unit.source.startsWith("https://") &&
        Date.parse(r.unit.effective) <= now &&
        Date.parse(r.expires) > now,
    );
    return { ...t, unit: r ? { ...r.unit, expires: r.expires } : undefined };
  });
}
export const reviewedUnits: readonly UnitReview[] = [];
