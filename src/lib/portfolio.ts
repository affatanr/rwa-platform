import { isAddress } from "@solana/addresses";
import Decimal from "decimal.js";
import { z } from "zod";
import { usable } from "./domain";
import type { Leg } from "./model";
export const programs = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
];
const account = z.object({
  account: z.object({
    owner: z.string(),
    data: z.object({
      parsed: z.object({
        type: z.literal("account"),
        info: z.object({
          owner: z.string(),
          mint: z.string(),
          tokenAmount: z.object({
            amount: z.string().regex(/^\d+$/),
            decimals: z.number().int().min(0).max(255),
          }),
        }),
      }),
    }),
  }),
});
export async function balances(owner: string, send: typeof fetch = fetch) {
  if (!isAddress(owner)) throw Error("Invalid Solana address");
  const out = new Map<string, Decimal>();
  for (const programId of programs) {
    const res: Response = await send(
      process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
      {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTokenAccountsByOwner",
          params: [
            owner,
            { programId },
            { encoding: "jsonParsed", commitment: "confirmed" },
          ],
        }),
      },
    );
    if (!res.ok) throw Error("RPC unavailable");
    const rows = z
      .object({ result: z.object({ value: z.array(account).max(15000) }) })
      .parse(await res.json()).result.value;
    for (const r of rows) {
      const i = r.account.data.parsed.info;
      if (
        i.owner !== owner ||
        r.account.owner !== programId ||
        !isAddress(i.mint)
      )
        continue;
      const n = new Decimal(i.tokenAmount.amount).div(
        new Decimal(10).pow(i.tokenAmount.decimals),
      );
      if (n.gt(0)) out.set(i.mint, (out.get(i.mint) || new Decimal(0)).plus(n));
    }
  }
  return out;
}
export function best(mint: string, markets: Leg[]) {
  return (
    markets
      .filter((l) => l.mint === mint && usable(l))
      .sort((a, b) => new Decimal(b.price).cmp(a.price))[0] || null
  );
}
