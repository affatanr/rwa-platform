"use client";
import { useState, useRef, useEffect } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Venue } from "@/lib/model";
import { IssuerOptions } from "./priority";
export const defaults = {
  q: "",
  exclude: [] as string[],
  groups: [] as string[],
  priority: "",
  direction: "",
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
  mode = "exchange",
  issuers = [],
}: {
  mode?: "exchange" | "issuer" | "tradfi";
  issuers?: { id: string; name: string }[];
  f: Filters;
  set: (v: Filters) => void;
  venues: Venue[];
  quotes: { id: string; symbol: string }[];
}) {
  const [search, query] = useState(""),
    [expanded, expand] = useState<string[]>([]);
  const change = (k: keyof Filters, v: string | boolean | string[]) =>
    set({ ...f, [k]: v });
  return (
    <div className="scannerFilters">
      <details className="venueDisclosure">
        <summary>
          Trading venues{" "}
          <small>
            {
              venues.filter(
                (v) => !f.groups.includes(v.kind) && !f.exclude.includes(v.id),
              ).length
            }
            /{venues.length} selected
          </small>
        </summary>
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
                {(expanded.includes(kind) || !!search) &&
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
      </details>
      <div className="fields">
        {mode === "tradfi" && (
          <>
            <label className="field">
              Direction
              <select
                value={f.direction}
                onChange={(e) => change("direction", e.target.value)}
              >
                <option value="">Both directions</option>
                <option value="premium">Premium</option>
                <option value="discount">Discount</option>
              </select>
            </label>
            <label className="field">
              Status
              <select
                value={f.status}
                onChange={(e) => change("status", e.target.value)}
              >
                <option value="current">Comparable prices</option>
                <option value="Current">Current session</option>
                <option value="Previous close">Previous close</option>
                <option value="Delayed">Delayed</option>
                <option value="Stale">Stale</option>
                <option value="Unavailable">Unavailable</option>
                <option value="all">All observations</option>
              </select>
            </label>
          </>
        )}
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
        {mode === "exchange" && (
          <>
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
          </>
        )}
        {mode === "issuer" ? (
          <fieldset className="issuerChoices">
            <legend>Issuers</legend>
            <label>
              <input
                type="checkbox"
                checked={!f.issuer}
                onChange={() => change("issuer", "")}
              />
              All issuers
            </label>
            {issuers.map((issuer) => (
              <label key={issuer.id}>
                <input
                  type="checkbox"
                  checked={!f.issuer || f.issuer.split(",").includes(issuer.id)}
                  onChange={() => {
                    const selected = new Set(
                      f.issuer
                        ? f.issuer.split(",")
                        : issuers.map((item) => item.id),
                    );
                    if (selected.has(issuer.id)) selected.delete(issuer.id);
                    else selected.add(issuer.id);
                    change(
                      "issuer",
                      selected.size === issuers.length
                        ? ""
                        : [...selected].join(","),
                    );
                  }}
                />
                {issuer.name}
              </label>
            ))}
            <small>Select at least two issuers to compare.</small>
          </fieldset>
        ) : (
          <label className="field">
            Issuer
            <select
              value={f.issuer}
              onChange={(e) => change("issuer", e.target.value)}
            >
              <IssuerOptions />
            </select>
          </label>
        )}
        {(
          [
            [
              "minSpread",
              mode === "tradfi"
                ? "Min. absolute gap (%)"
                : mode === "issuer"
                  ? "Min. discrepancy (%)"
                  : "Min. spread (%)",
            ],
            [
              "minVolume",
              mode === "issuer" ? "Min. 24h volume ($)" : "Min. volume ($)",
            ],
            [
              "minDepth",
              mode === "tradfi"
                ? "Min. liquidity ($)"
                : mode === "issuer"
                  ? "Min. 2% depth ($)"
                  : "Min. depth ($)",
            ],
            ["minDuration", "Min. duration (min)"],
            ["age", "Max. trade age (min)"],
          ] as const
        )
          .filter(
            ([key]) =>
              mode === "exchange" || !["minDuration", "age"].includes(key),
          )
          .map(([key, label]) => (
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
        {mode === "exchange" && (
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
        )}
      </div>
      <button className="textBtn" onClick={() => set({ ...defaults })}>
        Reset filters
      </button>
    </div>
  );
}
