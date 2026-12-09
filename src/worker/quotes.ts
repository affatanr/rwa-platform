export const stableMints: Record<string, { symbol: string; mint: string }> = {
  "usd-coin": {
    symbol: "USDC",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  },
  tether: {
    symbol: "USDT",
    mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  },
};
export function quoteIdentity(
  kind: "DEX" | "CEX",
  target: string,
  id?: string | null,
) {
  if (!id || !Object.hasOwn(stableMints, id)) return null;
  const quote = stableMints[id];
  return target === (kind === "DEX" ? quote.mint : quote.symbol)
    ? { id, symbol: quote.symbol }
    : null;
}
const families: Record<string, string> = {
  "raydium-clmm": "raydium",
  raydium2: "raydium",
  "raydium-launchlab": "raydium",
  "meteora-damm-v2": "meteora",
  "meteora-dbc": "meteora",
  "meteora-dlmm-pro": "meteora",
  "saros-amm": "saros",
  "saros-dlmm": "saros",
  orca_whirlpool: "orca",
};
export const venueFamily = (venue: string) =>
  Object.hasOwn(families, venue) ? families[venue] : venue;
