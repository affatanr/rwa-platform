import { createMeter } from "./egress";
import postgres from "postgres";
import { readFileSync } from "node:fs";
let connection: ReturnType<typeof postgres> | undefined;
export function connect(
  url = process.env.DATABASE_URL,
  onStatement?: () => void,
  role?: "web" | "worker",
) {
  if (!url) throw Error("Database configuration missing");
  const meter = role ? createMeter(role, onStatement) : undefined;
  const db = postgres(url, {
    ssl: {
      rejectUnauthorized: true,
      ca: readFileSync(
        process.env.DATABASE_CA_FILE || "certs/supabase-prod-ca-2021.crt",
        "utf8",
      ),
    },
    prepare: false,
    max: 2,
    idle_timeout: role ? 90 : 15,
    connect_timeout: 8,
    onnotice: () => {},
    ...(meter?.options ?? (onStatement ? { debug: onStatement } : {})),
    connection: {
      application_name: role ? "rwabit-" + role : "rwabit",
      statement_timeout: 15000,
    },
  });
  meter?.register(db);
  return db;
}
export function sql() {
  return (connection ??= connect(undefined, undefined, "web"));
}
export async function identity(
  url: string | undefined,
  db: ReturnType<typeof connect>,
) {
  if (!url) throw Error("Missing database target");
  const target = new URL(url);
  const ref =
    target.username.split(".")[1] ??
    target.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/)?.[1];
  let expected = process.env.RWABIT_PROJECT_REF;
  if (!expected) {
    const local = readFileSync(".codex/config.toml", "utf8")
      .split("[mcp_servers.supabase]")[1]
      ?.split(/^\[/m)[0];
    expected = local?.match(/project_ref=([a-z0-9]{20})\b/)?.[1];
  }
  if (
    !expected ||
    ref !== expected ||
    !(
      /\.pooler\.supabase\.com$/.test(target.hostname) ||
      target.hostname === "db." + ref + ".supabase.co"
    ) ||
    target.pathname != "/postgres"
  )
    throw Error("Database target cannot be verified");
  return db.begin("read only", async (tx) => {
    const [row] =
      await tx`select current_database()='postgres' as expected, current_setting('transaction_read_only')='on' as safe, pg_database_size(current_database())::bigint as bytes`;
    if (!row.expected || !row.safe) throw Error("Unexpected database identity");
    const objects =
      await tx`select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname not in ('rwabit','rwabit_migrations','auth','storage','realtime','extensions','graphql','graphql_public','net','vault','pgsodium','pgsodium_masks','supabase_functions','supabase_migrations','cron','information_schema') and n.nspname not like 'pg_%' and c.relkind in ('r','p','v','m','f','S') and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e') limit 1`;
    return {
      matches: true,
      readOnly: true,
      sizeMB: Number(row.bytes) / 1e6,
      unrelatedObjects: objects.length > 0,
    };
  });
}
