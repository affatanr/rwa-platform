// Require a provider quote identity AND the expected symbol (CEX) or exact mint
// on Solana. Expand only with independently verified network/token evidence.
const assets: Record<string, [string, string?]> = {
  "usd-coin": ["USDC", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
  tether: ["USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"],
  solana: ["SOL"],
  "wrapped-solana": ["SOL", "So11111111111111111111111111111111111111112"],
  bitcoin: ["BTC"],
  ethereum: ["ETH"],
  "ondo-u-s-dollar-token": ["USDON"],
};
export function quoteIdentity(
  kind: "DEX" | "CEX",
  target: string,
  id?: string | null,
  venue?: string,
) {
  if (kind === "CEX" && venue === "kraken" && !id && target === "USD")
    return { id: "fiat:USD", symbol: "USD" };
  if (!id || !Object.hasOwn(assets, id)) return null;
  const [symbol, mint] = assets[id];
  if (
    kind === "DEX"
      ? !mint || target !== mint
      : target !== symbol && !(id === "wrapped-solana" && target === "WSOL")
  )
    return null;
  return { id: id === "wrapped-solana" ? "solana" : id, symbol };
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
