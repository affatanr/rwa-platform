import { sql } from "./client";
export function egressPolicy(bytes: number, day: number, days: number) {
  const projected = (bytes * days) / Math.max(day, 1);
  return {
    projected,
    status:
      projected >= 4e9 ? "reduced" : projected >= 3e9 ? "warning" : "normal",
    ttl: projected >= 4e9 ? 120000 : 20000,
  };
}
// Count estimated DB-derived payload bytes only on cache misses. Flush in batches per web process.
let bytes = 0,
  last = 0,
  ttl = 20000;
let flushing = false;
export function cacheTTL() {
  return ttl;
}
export async function meter(result: unknown) {
  bytes += Buffer.byteLength(JSON.stringify(result ?? null));
  if (flushing || (Date.now() - last < 60000 && bytes < 1000000)) return;
  flushing = true;
  const batch = bytes;
  bytes = 0;
  last = Date.now();
  try {
    const date = new Date(),
      db = sql();
    const key = "egress:" + date.toISOString().slice(0, 7);
    const [r] =
      await db`insert into rwabit.control(id,data) values(${key},to_jsonb(${batch}::bigint)) on conflict(id) do update set data=to_jsonb((control.data::text)::bigint+${batch}::bigint),at=now() returning data`;
    ttl = egressPolicy(
      Number(r.data),
      date.getUTCDate(),
      new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
      ).getUTCDate(),
    ).ttl;
  } catch {
    bytes += batch;
    ttl = 120000;
  } finally {
    flushing = false;
  }
}
