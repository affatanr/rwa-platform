import Decimal from "decimal.js";
import { z } from "zod";
export type ReferenceInstrument = {
  stock: string;
  symbol: string;
  exchange: string;
  currency: "USD";
  feed: "iex" | "sip";
  rightsSource: string;
};
export type ReferenceQuote = {
  instrument: ReferenceInstrument;
  price: string;
  asOf: string;
  marketOpen: boolean;
  basis: "last trade";
};
export interface StockReferenceProvider {
  quotes(instruments: ReferenceInstrument[]): Promise<ReferenceQuote[]>;
}
export function premium(
  token: string,
  shares: string,
  quote: ReferenceQuote,
  now: number,
) {
  if (
    !quote.marketOpen ||
    now - Date.parse(quote.asOf) > 900000 ||
    Date.parse(quote.asOf) > now + 30000 ||
    !new Decimal(shares).gt(0) ||
    !new Decimal(quote.price).gt(0)
  )
    return null;
  return new Decimal(token)
    .div(shares)
    .div(quote.price)
    .minus(1)
    .times(100)
    .toString();
}
// The worker can use this adapter only after operator approval and per-instrument rights review.
export class AlpacaReference implements StockReferenceProvider {
  async quotes(instruments: ReferenceInstrument[]) {
    if (
      process.env.TRADFI_ENABLED !== "true" ||
      !process.env.ALPACA_API_KEY ||
      !process.env.ALPACA_API_SECRET ||
      !instruments.length
    )
      return [];
    if (
      instruments.length > 100 ||
      instruments.some(
        (i) =>
          !i.rightsSource.startsWith("https://") ||
          !i.exchange ||
          !i.stock ||
          i.feed !== instruments[0].feed,
      )
    )
      throw Error("Unverified reference mapping");
    const headers = {
      "APCA-API-KEY-ID": process.env.ALPACA_API_KEY,
      "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET,
    };
    const get = async (url: URL) => {
      const r = await fetch(url, {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw Error("Reference data unavailable");
      return r.json();
    };
    const url = new URL("https://data.alpaca.markets/v2/stocks/trades/latest");
    url.searchParams.set("symbols", instruments.map((i) => i.symbol).join(","));
    url.searchParams.set("feed", instruments[0].feed);
    const trades = z
      .object({
        trades: z.record(
          z.string(),
          z.object({
            p: z.number().positive(),
            t: z.string().datetime({ offset: true }),
          }),
        ),
      })
      .parse(await get(url)).trades;
    const clock = z
      .object({ is_open: z.boolean() })
      .parse(await get(new URL("https://api.alpaca.markets/v2/clock")));
    return instruments.flatMap((instrument) => {
      const trade = trades[instrument.symbol];
      return trade
        ? [
            {
              instrument,
              price: String(trade.p),
              asOf: trade.t,
              marketOpen: clock.is_open,
              basis: "last trade" as const,
            },
          ]
        : [];
    });
  }
}
