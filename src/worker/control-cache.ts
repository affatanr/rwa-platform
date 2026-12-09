import type { Sql } from "postgres";

// Cast JSONB to text so postgres.js does not deserialize before this read.
export async function cached<T>(
  db: Sql,
  key: string,
  ttl: number,
  read: () => Promise<T>,
): Promise<T> {
  const [r] =
    await db`select data::text as data,at from rwabit.control where id=${key}`;
  if (r && Date.now() - new Date(r.at).getTime() < ttl)
    return JSON.parse(r.data) as T;
  const v = await read();
  await db`insert into rwabit.control(id,data) values(${key},${JSON.stringify(v)}::text::jsonb) on conflict(id) do update set data=excluded.data,at=now()`;
  return v;
}
