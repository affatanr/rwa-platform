import type { IssuerMarket, IssuerStock } from "../src/lib/cross-types";
export const time = Date.now() - 5000;
const iso = new Date(time).toISOString();
export const tokens = [
  {
    issuer: "xstocks-ecosystem",
    issuerName: "xStocks",
    symbol: "EXMx",
    id: "exm-x",
    mint: "So11111111111111111111111111111111111111112",
  },
  {
    issuer: "ondo-tokenized-assets",
    issuerName: "Ondo",
    symbol: "EXMon",
    id: "exm-on",
    mint: "11111111111111111111111111111111",
  },
  {
    issuer: "securitize-ecosystem",
    issuerName: "Securitize",
    symbol: "EXM",
    id: "exm-s",
    mint: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  },
];
export function market(
  i: number,
  nativePrice: string,
  override: Partial<IssuerMarket> = {},
): IssuerMarket {
  const t = tokens[i];
  return {
    ...t,
    id: "market-" + i,
    asset: "example",
    coin: t.id,
    venue: "alpha",
    name: "Alpha",
    kind: "CEX",
    family: "alpha",
    quote: "USDC",
    quoteId: "usd-coin",
    nativePrice,
    price: "999",
    volume: "5000",
    up: "3000",
    down: "2000",
    at: iso,
    observed: iso,
    fetched: iso,
    interval: 120,
    flag: false,
    url: "https://example.org/markets/" + t.symbol,
    logo: null,
    status: "Current",
    ...override,
  };
}
export const stock: IssuerStock = {
  id: "example",
  name: "Example Class A",
  symbol: "EXM",
  listing: {
    security: "Example Class A Common Stock",
    exchange: "Test",
    asOf: iso,
    expires: new Date(time + 86400000).toISOString(),
  },
  image: null,
  tokens,
  partial: false,
  assetTier: "WARM",
  nextDueAt: new Date(time + 60000).toISOString(),
  markets: [
    market(0, "100"),
    market(1, "102"),
    market(0, "105", {
      id: "dex",
      venue: "delta",
      kind: "DEX",
      family: "delta",
      pool: "test",
      up: null,
      down: null,
      name: "Delta",
      liquidity: "15000",
    }),
  ],
};
