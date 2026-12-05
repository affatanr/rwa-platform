import type { Sql } from "postgres";
import { storageMode, storageLimits } from "./maintenance";
export async function storageHealth(db: Sql) {
  const [row] =
    await db`select pg_database_size(current_database())::bigint as bytes,current_setting('transaction_read_only')='on' as readonly`;
  if (!row || row.readonly) throw Error("Durable accounting unavailable");
  const bytes = Number(row.bytes);
  const mode = storageMode(bytes);
  const [r] =
    await db`insert into rwabit.control(id,data) values('storage-policy',jsonb_build_object('paused',${mode === "pause-history"}::boolean,'bytes',${bytes}::bigint))
 on conflict(id) do update set at=now(),data=jsonb_build_object('bytes',${bytes}::bigint,'paused',${mode === "pause-history"}::boolean or (coalesce((control.data->>'paused')::boolean,false) and ${bytes}::bigint>=${storageLimits().compact})) returning data`;
  return { bytes, mode, pauseHistory: r.data.paused === true };
}
