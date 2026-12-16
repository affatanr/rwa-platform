import type { Sql } from "postgres";
import { activateDirectory, activeDirectory, listing } from "./eligibility";
const day = 86400000;
const prefix = "https://www.nasdaqtrader.com/dynamic/SymDir/";
export function parseDirectory(text: string, other: boolean, now: number) {
  const lines = text.trimEnd().split(/\r?\n/),
    header = lines.shift()?.split("|") ?? [],
    stamp = lines
      .pop()
      ?.match(/^File Creation Time:\s*(\d{2})(\d{2})(\d{4})\d{2}:\d{2}\|+$/);
  if (
    !stamp ||
    ![
      "Security Name",
      "ETF",
      "Test Issue",
      other ? "ACT Symbol" : "Symbol",
      other ? "Exchange" : "Financial Status",
    ].every((k) => header.includes(k))
  )
    throw Error("Invalid listing directory");
  const asOf = stamp[3] + "-" + stamp[1] + "-" + stamp[2],
    ts = Date.parse(asOf);
  if (
    !Number.isFinite(ts) ||
    new Date(ts).toISOString().slice(0, 10) !== asOf ||
    ts > now + day ||
    now - ts > 7 * day
  )
    throw Error("Stale listing directory");
  const equities: Record<string, string[]> = Object.create(null);
  for (const line of lines) {
    const cells = line.split("|");
    if (cells.length !== header.length) throw Error("Incomplete listing row");
    const field = (k: string) => cells[header.indexOf(k)];
    const name = field("Security Name");
    if (
      field("ETF") !== "N" ||
      field("Test Issue") !== "N" ||
      (!other && field("Financial Status") !== "N") ||
      !/\b(common stock|common shares|ordinary shares|capital stock)\b/i.test(
        name,
      ) ||
      /\b(warrants?|units?|preferred|depositary|depository|rights?|notes?|fund|ETF|debentures?)\b/i.test(
        name,
      )
    )
      continue;
    if (other && !["A", "N", "P", "Z", "V"].includes(field("Exchange")))
      continue;
    const sym = field(other ? "ACT Symbol" : "Symbol");
    if (!/^[A-Z0-9.$-]{1,16}$/.test(sym)) continue;
    if (Object.hasOwn(equities, sym)) throw Error("Ambiguous listing symbol");
    equities[sym] = [name, other ? field("Exchange") : "NASDAQ"];
  }
  if (Object.keys(equities).length < 500)
    throw Error("Incomplete listing directory");
  return { asOf, equities };
}
let nextCheck = 0;
let previous:
  | { db: Sql; digest: string; directory: ReturnType<typeof activeDirectory> }
  | undefined;
export async function refreshDirectory(
  db: Sql,
  send = fetch,
  now = Date.now(),
) {
  if (nextCheck > now) return;
  const prior = previous?.db === db ? previous : undefined;
  const [saved] =
    await db`with latest as materialized (select data,encode(sha256(convert_to(data::text,'UTF8')),'hex') digest from rwabit.control where id='listing-directory')
    select digest,case when digest=${prior?.digest ?? null} then null else data end data from latest`;
  if (saved) {
    const directory = saved.data ?? prior?.directory;
    if (directory) {
      previous = { db, digest: saved.digest, directory };
      activateDirectory(directory);
    }
  }
  const [state] =
    await db`select data from rwabit.control where id='listing-refresh'`;
  const current = activeDirectory();
  nextCheck = Math.min(
    now + 3600000,
    Math.max(Date.parse(current.asOf) + 7 * day, state?.data?.retryAt ?? 0),
  );
  if (nextCheck > now) return;
  try {
    const fetchSource = async (other: boolean) => {
      const r = await send(
        prefix + (other ? "otherlisted" : "nasdaqlisted") + ".txt",
        { redirect: "error", signal: AbortSignal.timeout(12000) },
      );
      if (!r.ok) throw Error("Directory unavailable");
      const data = await r.text();
      if (data.length > 6e6) throw Error("Directory size");
      return parseDirectory(data, other, now);
    };
    const a = await fetchSource(false),
      b = await fetchSource(true);
    if (a.asOf !== b.asOf || a.asOf < current.asOf)
      throw Error("Inconsistent listing dates");
    const equities = { ...a.equities, ...b.equities };
    if (
      Object.keys(equities).length !==
        Object.keys(a.equities).length + Object.keys(b.equities).length ||
      Object.keys(equities).length < Object.keys(current.equities).length * 0.75
    )
      throw Error("Incomplete listing coverage");
    const next = { asOf: a.asOf, equities };
    await db.begin(async (tx) => {
      const rows =
        await tx`select id,name,symbol from rwabit.asset where data?'listing'`;
      const checked = rows.map((r) => ({
        id: r.id,
        evidence: listing(r.id, r.name, r.symbol, now, next),
      }));
      await tx`update rwabit.asset a set data=case when c.evidence is null then a.data-'listing' else jsonb_set(a.data,'{listing}',c.evidence) end from jsonb_to_recordset(${JSON.stringify(checked)}::text::jsonb)c(id text,evidence jsonb) where a.id=c.id`;
      await tx`insert into rwabit.control(id,data) values('listing-directory',${JSON.stringify(next)}::text::jsonb),('listing-refresh',${JSON.stringify({ asOf: a.asOf, source: "Nasdaq Trader", retryAt: now + day, ok: true })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
    });
    activateDirectory(next);
    nextCheck = now + day;
  } catch {
    nextCheck = now + 3600000;
    await db`insert into rwabit.control(id,data) values('listing-refresh',${JSON.stringify({ ok: false, retryAt: nextCheck, lastGood: current.asOf })}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
  }
}
