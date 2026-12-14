import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

// Only the operator's read-only diagnostics may recover a trailing empty
// duplicate. Never infer a target for ingestion, maintenance or migrations.
export function duplicateTarget(text: string) {
  const entries = text
    .split(/\r?\n/)
    .flatMap((line) =>
      /^\s*(?:export\s+)?DATABASE_URL\s*=/.test(line)
        ? [parseEnv(line).DATABASE_URL]
        : [],
    );
  if (entries.length !== 2 || entries[1] !== "" || !entries[0]) return;
  const url = new URL(entries[0]);
  if (
    ["postgres:", "postgresql:"].includes(url.protocol) &&
    url.hostname.endsWith(".pooler.supabase.com") &&
    url.port === "5432" &&
    url.pathname === "/postgres" &&
    !url.search &&
    !url.hash
  )
    return entries[0];
}

export function diagnosticTarget() {
  if (process.env.DATABASE_URL !== "") return process.env.DATABASE_URL;
  const url = duplicateTarget(readFileSync(".env", "utf8"));
  if (url)
    console.warn(
      "Duplicate DATABASE_URL. Using the only populated Session pooler entry for read-only checks. Remove the trailing empty assignment before starting services.",
    );
  return url;
}
