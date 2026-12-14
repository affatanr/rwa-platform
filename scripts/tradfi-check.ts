// Explicit, private verification only. No market writes, worker, provider logs
// or access to the public API. Prints aggregate counts, never response bodies.
import { z } from "zod";
import { connect, identity } from "../src/db/client";
import { coverageSchema } from "../src/db/readiness";
import { diagnosticTarget } from "./read-target";
import {
  alpacaRead,
  AlpacaFailure,
  hasStockKeys,
  symbolBatches,
} from "../src/worker/alpaca";
import {
  calendar,
  instrument,
  stockIndex,
  snapshot,
} from "../src/worker/stock";
import {
  sessionAt,
  sessionOf,
  tradingDate,
  referenceFor,
} from "../src/lib/tradfi";
import type { Asset } from "../src/lib/model";

async function inventory() {
  const url = diagnosticTarget();
  if (!url) throw Error();
  const db = connect(url);
  try {
    if (
      (await identity(url, db)).unrelatedObjects ||
      (await coverageSchema(db)) !== "ready"
    )
      throw Error();
    return await db.begin(
      "read only",
      (tx) => tx<{ data: Asset; monitored: boolean }[]>`
      select a.data, exists(select 1 from rwabit.market m where m.asset=a.id) monitored
      from rwabit.eligible_asset a order by a.symbol limit 1001`,
    );
  } finally {
    await db.end();
  }
}
let attempts = 0;
let stage = "read-only inventory";
async function read(
  name: Parameters<typeof alpacaRead>[0],
  params: Record<string, string> = {},
) {
  stage = name;
  if (attempts >= 16) throw Error();
  attempts++;
  const result = await alpacaRead(name, params, (rpm) =>
    console.log(name, "rate limit header", rpm),
  );
  console.log(name, "HTTP OK");
  return result;
}
async function verify() {
  if (process.env.TRADFI_ENABLED !== "true" || !hasStockKeys()) {
    console.error(
      "Private check requires TRADFI_ENABLED and both Alpaca credentials.",
    );
    process.exitCode = 1;
    return;
  }
  const rows = await inventory();
  if (!rows.length || rows.length > 1000) throw Error();
  const symbols = [
    ...new Set(
      rows
        .map((r) => r.data.symbol)
        .filter((s) => /^[A-Z][A-Z.]{0,9}$/.test(s)),
    ),
  ];
  if (!symbols.length) throw Error();
  console.log({
    assets: rows.length,
    symbols: symbols.length,
    monitored: rows.filter((r) => r.monitored).length,
  });
  // Establish reachability of both independent hosts before requesting the directory.
  const batches = symbolBatches(symbols);
  const first = batches[0];
  let initial: unknown;
  try {
    initial = await read("snapshots", { symbols: first.join(",") });
  } catch (e) {
    if (!(e instanceof AlpacaFailure) || e.status) throw e;
    console.error(e.message);
    process.exitCode = 1;
  }
  const clock = z
    .object({
      timestamp: z.string().datetime({ offset: true }),
      is_open: z.boolean(),
    })
    .parse(await read("clock"));
  if (!initial) return;
  const now = Date.now();
  if (Math.abs(Date.parse(clock.timestamp) - now) > 60000) throw Error();
  const sessions = calendar
    .parse(
      await read("calendar", {
        start: tradingDate(now - 10 * 86400000),
        end: tradingDate(now + 10 * 86400000),
      }),
    )
    .map(sessionOf)
    .sort((a, b) => a.open - b.open);
  const session = sessionAt({ sessions, checked: now }, now);
  if (!session || !!session.active !== clock.is_open) throw Error();
  console.log("calendar agrees with clock", clock.is_open ? "open" : "closed");
  const directory = z
    .array(instrument)
    .max(50000)
    .parse(
      await read("assets", { status: "active", asset_class: "us_equity" }),
    );
  const match = stockIndex(directory);
  const matched = rows.filter(({ data }) => match(data));
  const verified = new Set(matched.map((r) => r.data.symbol));
  let valid = 0,
    references = 0,
    matchedRefs = 0;
  for (const [i, batch] of batches.entries()) {
    const payload = z
      .record(z.string(), z.unknown())
      .parse(
        i === 0
          ? initial
          : await read("snapshots", { symbols: batch.join(",") }),
      );
    for (const symbol of batch) {
      const entry = snapshot.safeParse(payload[symbol]);
      if (!entry.success) continue;
      valid++;
      if (referenceFor(entry.data, session, Date.now())) {
        references++;
        if (verified.has(symbol)) matchedRefs++;
      }
    }
  }
  console.log({
    validSnapshots: valid,
    referenceCandidates: references,
    matched: matched.length,
    matchedRefs,
    matchedWithMarkets: matched.filter((r) => r.monitored).length,
  });
  if (!matchedRefs) process.exitCode = 1;
  const sample = matched
    .filter((r) => r.monitored)
    .slice(0, 10)
    .map((r) => r.data.symbol);
  if (!sample.length) throw Error();
  const t = z
    .string()
    .datetime({ offset: true })
    .refine((t) => Date.parse(t) <= Date.now() + 30000);
  const positive = z.number().finite().positive();
  for (const endpoint of ["trades", "quotes", "bars"] as const) {
    const payload = z.record(z.string(), z.unknown()).parse(
      await read(endpoint, {
        symbols: sample.join(","),
        ...(endpoint === "bars"
          ? {
              timeframe: "1Day",
              start: session.last.date + "T00:00:00Z",
              end: new Date(
                Math.min(now - 16 * 60000, session.last.close + 3600000),
              ).toISOString(),
              adjustment: "raw",
              limit: "100",
            }
          : {}),
      }),
    );
    const entries = z.record(z.string(), z.unknown()).parse(payload[endpoint]);
    const schema =
      endpoint === "trades"
        ? z.object({ t, p: positive })
        : endpoint === "quotes"
          ? z.object({ t, bp: positive, ap: positive })
          : z.array(z.object({ t, c: positive })).nonempty();
    const valid = sample.filter(
      (s) => schema.safeParse(entries[s]).success,
    ).length;
    const oneSided =
      endpoint === "quotes"
        ? sample.filter(
            (s) =>
              z
                .object({
                  t,
                  bp: z.number().nonnegative(),
                  ap: z.number().nonnegative(),
                })
                .refine((q) => q.bp > 0 !== q.ap > 0)
                .safeParse(entries[s]).success,
          ).length
        : undefined;
    console.log(endpoint, { sample: sample.length, valid, oneSided });
    if (!valid) process.exitCode = 1;
  }
}
verify()
  .catch((e) => {
    console.error(
      "Verification stopped.",
      e instanceof AlpacaFailure ? e.message : stage + " validation failed",
    );
    process.exitCode = 1;
  })
  .finally(() => console.log("Alpaca attempts", attempts));
