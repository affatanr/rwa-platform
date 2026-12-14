import type { Leg, Page } from "./model";

export type StockReference = {
  price: string;
  at: string;
  kind: "IEX trade" | "IEX close";
};
export type StockSummary = {
  stocks: number;
  markets: number;
  highest: string | null;
  lowest: string | null;
  session: "Open" | "Closed" | "Unknown";
  asOf: string | null;
  enabled: boolean;
};
export type StockRow = {
  asset: string;
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  leg: Leg;
  issuerName: string;
  reference: StockReference | null;
  status: "Current" | "Previous close" | "Delayed" | "Stale" | "Unavailable";
  premium: string | null;
  trend: (number | null)[];
};
export type StockPage = Page<StockRow> & { summary: StockSummary };
