export class AssetScanError extends Error {}
// Only these messages can reach operator output or persistent retry state.
const reasons = new Set([
  "Venue verification incomplete",
  "Confirm provider billing period",
  "Confirm account usage baseline",
  "Provider access expired",
  "Invalid budget setting",
  "Service headroom exhausted",
  "Invalid service allocation",
  "Invalid ranking volume threshold",
  "Account credit ceiling reached",
  "Quota unavailable or reserved",
  "Quota reconciliation cooling down",
  "Rate window full",
  "Initial discovery limit",
  "Provider unavailable",
  "Provider cooling down",
  "Listing evidence expired",
  "Worker lease lost",
  "Untrusted provider quota",
  "DEX step requires enabled ingestion",
  "Overlapping billing period",
  "Repeated ticker page",
  "Repeated pool page",
  "Malformed pool page",
  "Malformed ticker page",
  "Batch verification requires enabled ingestion and standalone mode",
  "Incomplete DEX registry",
  "Incomplete catalog",
  "Incomplete issuer directory",
  "Bounded verification request limit",
  "Bounded verification interrupted",
  "No representative exchange coverage",
  "No representative DEX coverage",
  "Representative batch exceeds limit",
  "Insufficient verified Solana pools for bounded verification",
  "Unexpected pool page size",
  "Empty verified catalog",
  "Durable accounting unavailable",
  "Persistence unavailable",
  "fetch failed",
]);
export function safeReason(error: unknown) {
  const e = error as { message?: string; code?: string; name?: string };
  if (error instanceof AssetScanError) return error.message;
  if (
    e?.message &&
    (reasons.has(e.message) || /^Provider HTTP \d{3}$/.test(e.message))
  )
    return e.message;
  if (e?.name === "TimeoutError" || e?.name === "AbortError")
    return "Provider request timed out";
  if (e?.name === "ZodError") return "Provider response failed validation";
  if (e?.code && /^[A-Z0-9_]{2,32}$/.test(e.code))
    return "Database or connection error " + e.code;
  return "Worker operation failed";
}

export function operatorReason(error: unknown) {
  const reason = safeReason(error);
  switch (reason) {
    case "Confirm provider billing period":
      return "Invalid billing period. Verify COINGECKO_PERIOD_START and COINGECKO_PERIOD_END against the active provider window.";
    case "Confirm account usage baseline":
      return "Invalid usage baseline. Verify COINGECKO_PERIOD_OPENING_USED is the confirmed account usage at period opening.";
    case "Provider access expired":
      return "Provider access has expired. Verify account entitlement and COINGECKO_ACCESS_EXPIRES_AT before restarting.";
    case "Provider HTTP 401":
    case "Provider HTTP 403":
      return (
        reason +
        ". Access denied. Verify key entitlement and expiry before restarting."
      );
    default:
      return reason;
  }
}
