"use client";
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
function listen(fn: () => void) {
  window.addEventListener("storage", fn);
  window.addEventListener("rwabit-change", fn);
  return () => {
    window.removeEventListener("storage", fn);
    window.removeEventListener("rwabit-change", fn);
  };
}
export function useLocal<T>(key: string, initial: T): [T, (value: T) => void] {
  const storage = "rwabit.v1." + key;
  const raw = useSyncExternalStore(
    listen,
    () => {
      try {
        return localStorage.getItem(storage);
      } catch {
        return null;
      }
    },
    () => null,
  );
  let value = initial;
  if (raw)
    try {
      const parsed = JSON.parse(raw);
      if (
        parsed !== null &&
        typeof parsed === typeof initial &&
        Array.isArray(parsed) === Array.isArray(initial)
      )
        value = parsed;
    } catch {}
  return [
    value,
    (v: T) => {
      try {
        localStorage.setItem(storage, JSON.stringify(v));
        window.dispatchEvent(new Event("rwabit-change"));
      } catch {}
    },
  ];
}
export const pendingCoverage = "Awaiting verified market coverage";
export function useRead<T>(path: string, enabled = true) {
  const interval = /^(venues|quotes)$/.test(path)
    ? 300000
    : (path.startsWith("cross-issuer/") || path.startsWith("tradfi/")) &&
        path.includes("/history?")
      ? 60000
      : path.startsWith("assets")
        ? 30000
        : 15000;
  return useQuery<T & { coverage?: "pending" }>({
    queryKey: ["read", path],
    enabled,
    staleTime: interval - 1000,
    refetchInterval: interval,
    refetchIntervalInBackground: false,
    retry: false,
    queryFn: async ({ signal }) => {
      const r = await fetch("/api/" + path, { signal });
      if (!r.ok)
        throw Error(
          r.headers.get("X-RWAbit-Coverage") === "pending"
            ? pendingCoverage
            : r.status === 404
              ? "Unavailable or expired"
              : r.status === 429
                ? "Request limit reached. Try again shortly."
                : "Data temporarily unavailable",
        );
      return r.json();
    },
  });
}
export function stamp(v: string | null | undefined) {
  if (!v) return "Awaiting first scan";
  return (
    new Intl.DateTimeFormat("en-GB", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
    }).format(new Date(v)) + " UTC"
  );
}
export function duration(start: string, end: string) {
  const min = Math.max(
    0,
    Math.floor((Date.parse(end) - Date.parse(start)) / 60000),
  );
  return min >= 60 ? Math.floor(min / 60) + "h " + (min % 60) + "m" : min + "m";
}
