import type { Asset, Leg, Pair, Token, Page } from "./model";

export type IssuerMarket = Leg & {
  nativePrice: string;
  issuerName: string;
  quoteId: "usd-coin" | "tether";
  status: "Current" | "Stale" | "Flagged";
};

export type IssuerComparison = Omit<Pair, "since" | "mode" | "low" | "high"> & {
  mode: "issuer";
  basis: "reported-token";
  normalization: "unverified";
  low: IssuerMarket;
  high: IssuerMarket;
  since: null;
  trend?: (number | null)[];
  sampledMs?: number | null;
  issuerCount: number;
  registeredIssuerCount: number;
  marketCount: number;
};

export type IssuerPage = Page<IssuerComparison> & {
  summary: {
    stocks: number;
    issuers: number;
    highest: string | null;
    markets: number;
    asOf: string | null;
  };
  issuers: { id: string; name: string }[];
};
export type IssuerStock = Pick<
  Asset,
  "id" | "name" | "symbol" | "image" | "listing"
> & {
  tokens: Token[];
  markets: IssuerMarket[];
  partial: boolean;
  assetTier: string | null;
  nextDueAt: string | null;
};
export type IssuerDetail = IssuerStock & { comparisons: IssuerComparison[] };
export type CrossPoint = {
  time: number;
  prices: Record<string, { value: string; at: number; venue: string }>;
  discrepancy: {
    spread: string;
    low: string;
    high: string;
    at: number;
    durationMs: number | null;
  } | null;
};
export type IssuerHistory = {
  points: CrossPoint[];
  resolution: number;
};
