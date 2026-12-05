export type Mode = "exchange" | "issuer" | "tradfi";
export type Token = {
  id: string;
  mint: string;
  issuer: string;
  issuerName: string;
  symbol: string;
  unit?: {
    shares: string;
    source: string;
    effective: string;
    expires?: string;
    rights: string;
  };
};
export type Asset = {
  id: string;
  name: string;
  symbol: string;
  image: string | null;
  price: string | null;
  volume: string | null;
  cap: string | null;
  change: string | null;
  source: string | null;
  listing?: {
    security: string;
    exchange: string;
    asOf: string;
    expires: string;
  };
};
export type Leg = {
  id: string;
  asset: string;
  mint: string;
  coin: string;
  issuer: string;
  symbol: string;
  venue: string;
  name: string;
  kind: "CEX" | "DEX";
  quote: string;
  quoteId?: string;
  nativePrice?: string;
  family?: string;
  price: string;
  volume: string | null;
  up: string | null;
  down: string | null;
  at: string;
  fetched: string | null;
  observed: string;
  interval: number;
  flag: boolean;
  url: string | null;
  logo: string | null;
  unit?: Token["unit"];
};
export type Pair = {
  tier?: "HOT" | "WARM" | "COLD" | "ULTRA COLD" | "DORMANT" | null;
  id: string;
  asset: string;
  symbol: string;
  name: string;
  image: string | null;
  mode: "exchange" | "issuer";
  low: Leg;
  high: Leg;
  spread: string;
  difference: string;
  volume: string | null;
  depth: string | null;
  since: string;
  seen: string;
  closed: string | null;
  partial: boolean;
};
export type Point = {
  time: number;
  low: number | null;
  high: number | null;
  spread: number | null;
};
export type AssetRow = Asset & {
  tokens: Token[];
  venues: number;
  spread: string | null;
  scanned: string | null;
  partial: boolean;
};
export type Summary = {
  stocks: number | null;
  venues: number | null;
  opportunities: number | null;
  highest: string | null;
  asOf: string | null;
  scanned: number | null;
  partial: number | null;
  offline?: boolean;
};
export type Venue = { id: string; name: string; kind: "CEX" | "DEX" };
export type Page<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
