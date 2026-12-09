"use client";
import { useSyncExternalStore } from "react";
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined,
  clock = 0;
function tick() {
  if (document.hidden) return;
  clock = Date.now();
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  if (listeners.size === 1) {
    tick();
    timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    }
  };
}
export function Countdown({ due }: { due?: string | null }) {
  const now = useSyncExternalStore(
    subscribe,
    () => clock,
    () => 0,
  );
  if (!due || !now) return <span className="muted">—</span>;
  const s = Math.ceil((Date.parse(due) - now) / 1000);
  return (
    <time
      className="countdown"
      dateTime={due}
      title={new Date(due).toUTCString()}
    >
      {s < -15
        ? "Delayed"
        : s <= 0
          ? "Due"
          : s >= 86400
            ? Math.ceil(s / 86400) + "d"
            : s >= 3600
              ? Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m"
              : Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0")}
    </time>
  );
}
export const issuerNames: Record<string, string> = {
  "xstocks-ecosystem": "xStocks",
  "ondo-tokenized-assets": "Ondo",
  "securitize-ecosystem": "Securitize",
  "backpack-securities-ecosystem": "Backpack Securities",
};
export function IssuerOptions() {
  return (
    <>
      <option value="">All issuers</option>
      {Object.entries(issuerNames).map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </>
  );
}
