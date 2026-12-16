import type { Sql } from "postgres";

// The single shared DEX registry is immutable until its persisted deadline.
// Keep at most one such snapshot per connection pool and coalesce cold loads.
const local = new WeakMap<
  Sql,
  { key: string; until: number; value: Promise<unknown> }
>();
export function dexRegistry<T>(
  db: Sql,
  ttl: number,
  read: () => Promise<T>,
): Promise<T> {
  const key = "solana-dexes-v2";
  const hit = local.get(db);
  if (hit && hit.until > Date.now()) return hit.value as Promise<T>;
  const snapshot: { key: string; until: number; value: Promise<T> } = {
    key,
    until: Infinity,
    value: cached(db, key, ttl, read, (until) => (snapshot.until = until)),
  };
  local.set(db, snapshot);
  return snapshot.value.catch((error) => {
    if (local.get(db) === snapshot) local.delete(db);
    throw error;
  });
}

// Cast JSONB to text so postgres.js does not deserialize before this read.
export async function cached<T>(
  db: Sql,
  key: string,
  ttl: number,
  read: () => Promise<T>,
  setExpiry: (until: number) => void = () => {},
): Promise<T> {
  const [r] =
    await db`select data::text as data,at from rwabit.control where id=${key}`;
  if (r && Date.now() - new Date(r.at).getTime() < ttl) {
    setExpiry(new Date(r.at).getTime() + ttl);
    return JSON.parse(r.data) as T;
  }
  const v = await read();
  const loaded = Date.now();
  await db`insert into rwabit.control(id,data) values(${key},${JSON.stringify(v)}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
  setExpiry(loaded + ttl);
  return v;
}

// Callers warming a shared cache need only the expiry decision on a hit.
export async function refreshIfDue(
  db: Sql,
  key: string,
  ttl: number,
  read: () => Promise<unknown>,
) {
  const [hit] =
    await db`select 1 from rwabit.control where id=${key} and at>${new Date(Date.now() - ttl).toISOString()}::timestamptz`;
  if (hit) return;
  const value = await read();
  await db`insert into rwabit.control(id,data) values(${key},${JSON.stringify(value)}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
}
