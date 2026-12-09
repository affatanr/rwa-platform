"use client";
import { useState, useRef, useEffect } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Venue, Mode } from "@/lib/model";
import { IssuerOptions } from "./priority";
export const defaults = {
  q: "",
  exclude: [] as string[],
  groups: [] as string[],
  priority: "",
  issuer: "",
  quote: "",
  hideLow: false,
  minSpread: "",
  minVolume: "",
  minDepth: "",
  minDuration: "",
  age: "",
  status: "current",
  watch: false,
  capital: "",
  cost: "",
  fixed: "",
  sort: "spread",
  dir: "desc",
  pageSize: 25,
};
export type Filters = typeof defaults;
function Check({
  checked,
  partial,
  toggle,
  label,
}: {
  checked: boolean;
  partial: boolean;
  toggle: () => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial;
  }, [partial]);
  return (
    <label>
      <input ref={ref} type="checkbox" checked={checked} onChange={toggle} />
      {label}
    </label>
  );
}
export function FilterPanel({
  f,
  set,
  quotes,
  venues,
  mode,
}: {
  f: Filters;
  set: (v: Filters) => void;
  venues: Venue[];
  quotes: { id: string; symbol: string }[];
  mode: Mode;
}) {
  const [search, query] = useState(""),
    [expanded, expand] = useState<string[]>(["CEX", "DEX"]);
  const change = (k: keyof Filters, v: string | boolean | string[]) =>
    set({ ...f, [k]: v });
  return (
    <>
      <div className="formTitle">
        Trading venues
        <button
          className="textBtn"
          onClick={() => set({ ...f, exclude: [], groups: [] })}
        >
          Select all
        </button>
      </div>
      <input
        aria-label="Search venues"
        placeholder="Search venues…"
        value={search}
        onChange={(e) => query(e.target.value)}
      />
      <div className="venueTree">
        {(["CEX", "DEX"] as const).map((kind) => {
          const children = venues.filter((v) => v.kind === kind),
            disabled = f.groups.includes(kind);
          const count = disabled
            ? 0
            : children.filter((v) => !f.exclude.includes(v.id)).length;
          return (
            <div key={kind}>
              <div className="treeHead">
                <button
                  className="icon"
                  aria-label={"Expand " + kind}
                  aria-expanded={expanded.includes(kind)}
                  onClick={() =>
                    expand(
                      expanded.includes(kind)
                        ? expanded.filter((x) => x !== kind)
                        : [...expanded, kind],
                    )
                  }
                >
                  {expanded.includes(kind) ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                </button>
                <Check
                  label={kind}
                  checked={!disabled && count === children.length}
                  partial={count > 0 && count < children.length}
                  toggle={() => {
                    const off = !disabled && count === children.length;
                    set({
                      ...f,
                      groups: [
                        ...f.groups.filter((x) => x !== kind),
                        ...(off ? [kind] : []),
                      ],
                      exclude: f.exclude.filter(
                        (x) => !children.some((v) => v.id === x),
                      ),
                    });
                  }}
                />
                <small>
                  {count}/{children.length}
                </small>
              </div>
              {expanded.includes(kind) &&
                children
                  .filter((v) =>
                    v.name.toLowerCase().includes(search.toLowerCase()),
                  )
                  .map((v) => (
                    <label className="treeChild" key={v.id}>
                      <input
                        type="checkbox"
                        checked={!disabled && !f.exclude.includes(v.id)}
                        onChange={() => {
                          if (disabled)
                            set({
                              ...f,
                              groups: f.groups.filter((x) => x !== kind),
                              exclude: [
                                ...new Set([
                                  ...f.exclude,
                                  ...children
                                    .filter((x) => x.id !== v.id)
                                    .map((x) => x.id),
                                ]),
                              ].filter((x) => x !== v.id),
                            });
                          else
                            change(
                              "exclude",
                              f.exclude.includes(v.id)
                                ? f.exclude.filter((x) => x !== v.id)
                                : [...f.exclude, v.id],
                            );
                        }}
                      />
                      {v.name}
                    </label>
                  ))}
            </div>
          );
        })}
      </div>
      <div className="fields">
        <label className="field">
          Quote asset
          <select
            value={f.quote}
            onChange={(e) => change("quote", e.target.value)}
          >
            <option value="">All quotes</option>
            {quotes.map((q) => (
              <option key={q.id} value={q.id}>
                {q.symbol}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={f.hideLow}
            onChange={(e) => change("hideLow", e.target.checked)}
          />
          Hide low-volume routes
        </label>
        <label className="field">
          Priority
          <select
            value={f.priority}
            onChange={(e) => change("priority", e.target.value)}
          >
            <option value="">All priorities</option>
            {["HOT", "WARM", "COLD"].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Issuer
          <select
            value={f.issuer}
            onChange={(e) => change("issuer", e.target.value)}
          >
            <IssuerOptions />
          </select>
        </label>
        {(
          [
            ["minSpread", "Min. spread (%)"],
            ["minVolume", "Min. volume ($)"],
            ["minDepth", "Min. depth ($)"],
            ["minDuration", "Min. duration (min)"],
            ["age", "Max. trade age (min)"],
          ] as const
        ).map(([key, label]) => (
          <label className="field" key={key}>
            {label}
            <input
              type="number"
              min="0"
              step="any"
              value={f[key]}
              onChange={(e) => change(key, e.target.value)}
            />
          </label>
        ))}
        <label className="field">
          Status
          <select
            value={f.status}
            onChange={(e) => change("status", e.target.value)}
          >
            <option value="current">Current</option>
            <option value="stale">Stale</option>
            <option value="closed">Closed</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={f.watch}
            onChange={(e) => change("watch", e.target.checked)}
          />
          Watchlist only
        </label>
      </div>
      {mode === "exchange" && (
        <details>
          <summary>Estimated net assumptions</summary>
          <div className="fields">
            {(
              [
                ["capital", "Capital ($)"],
                ["cost", "Total costs (%)"],
                ["fixed", "Fixed costs ($)"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="field">
                {label}
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={f[k]}
                  onChange={(e) => change(k, e.target.value)}
                />
              </label>
            ))}
          </div>
        </details>
      )}
      <button className="textBtn" onClick={() => set({ ...defaults })}>
        Reset filters
      </button>
    </>
  );
}
