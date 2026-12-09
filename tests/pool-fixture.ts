import { poolProof } from "../src/worker/dex";
import { stableMints } from "../src/worker/quotes";
import type { Token } from "../src/lib/model";
export function rawPool(
  base: string,
  dex: string,
  quote = stableMints["usd-coin"].mint,
  address = "11111111111111111111111111111111",
) {
  const rel = (id: string, type: string) => ({ data: { id, type } });
  return {
    type: "pool",
    id: "solana_" + address,
    attributes: {
      address,
      base_token_price_quote_token: "777",
      reserve_in_usd: "92000",
      volume_usd: { h24: "1500" },
    },
    relationships: {
      base_token: rel("solana_" + base, "token"),
      quote_token: rel("solana_" + quote, "token"),
      dex: rel(dex, "dex"),
    },
  };
}
export const proof = (
  asset: string,
  token: Token,
  dex: string,
  quote: string,
  at: string,
) =>
  poolProof(
    rawPool(token.mint, dex, quote),
    asset,
    token,
    "fixture",
    Date.parse(at),
  )!;
