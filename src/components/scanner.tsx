"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import {
  Activity,
  ArrowDownUp,
  ArrowLeftRight,
  ChartNoAxesCombined,
  ChevronRight,
  Columns3,
  GitCompareArrows,
  Layers3,
  Search,
  SlidersHorizontal,
  Landmark,
  Clock3,
  Info,
  Network,
  RefreshCw,
} from "lucide-react";
import { Badge } from "./primitives/badge";
import { lowVolume, volumeWarning } from "@/lib/quality";
import { defaults, FilterPanel, type Filters } from "./filters";
import { AssetName, DialogBox, Empty, Pager, StarButton } from "./ui";
import { duration, stamp, useLocal, useRead, pendingCoverage } from "./state";
import type { Leg, Mode, Page, Pair, Summary, Venue } from "@/lib/model";
import { money, pct, estimate } from "@/lib/money";
export function LegLine({ l, issuer }: { l: Leg; issuer?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <div className="leg">
      {l.logo && failed !== l.logo ? (
        <img
          src={l.logo}
          onError={() => setFailed(l.logo)}
          referrerPolicy="no-referrer"
          alt=""
          width="16"
          height="16"
        />
      ) : (
        <i className="venueInitial">{l.name[0]}</i>
      )}
      <span>
        <b>
          {l.url ? (
            <a
              href={l.url}
              onClick={(e) => e.stopPropagation()}
              target="_blank"
              rel="noopener noreferrer"
            >
              {l.name}
            </a>
          ) : (
            l.name
          )}
        </b>{" "}
        <Badge variant="outline">{l.kind}</Badge>
        <small>
          {issuer ? l.issuer + " · " : ""}
          {l.symbol}/{l.quote.length > 14 ? l.quote.slice(0, 5) + "…" : l.quote}
        </small>
      </span>
      <strong>{money(l.price)}</strong>
    </div>
  );
}
import { Countdown, issuerNames } from "./priority";
const modes = [
  { id: "exchange", label: "Exchange Arbitrage", icon: ArrowLeftRight },
  { id: "issuer", label: "Cross-Issuer", icon: GitCompareArrows },
  { id: "tradfi", label: "TradFi vs DeFi", icon: Landmark },
] as const;
export function Scanner() {
  const params = useSearchParams(),
    router = useRouter();
  const mode: Mode =
    modes.find((m) => m.id === params.get("mode"))?.id || "exchange";
  const summary = useRead<Summary>("overview");
  const s = summary.data;
  const metrics = [
    {
      label: "Tracked stocks",
      val: s?.stocks,
      icon: Layers3,
      sub: "Verified Solana token mappings",
    },
    {
      label: "Trading venues",
      val: s?.venues,
      icon: Network,
      sub: "Observed spot markets",
    },
    {
      label: "Current discrepancies",
      val: s?.opportunities,
      icon: Activity,
      sub: "Qualified venue comparisons",
    },
    {
      label: "Highest gross spread",
      val: pct(s?.highest),
      icon: ChartNoAxesCombined,
      sub: "Same-token · indicative",
    },
  ];
  return (
    <>
      <div className="titleRow">
        <div>
          <h1>Market overview</h1>
          <p className="subtitle">
            Price discrepancies across Solana tokenized stocks.
          </p>
        </div>
        <span className="timeChip">
          <Clock3 size={14} />
          {summary.isError
            ? "Snapshot unavailable"
            : s?.coverage === "pending"
              ? pendingCoverage
              : stamp(s?.asOf)}
        </span>
      </div>
      <div className="metrics">
        {metrics.map(({ label, val, icon: Icon, sub }) => (
          <section className="metric" key={label}>
            <div>
              {label}
              <Icon size={17} />
            </div>
            <strong>{val ?? "—"}</strong>
            <small>{sub}</small>
          </section>
        ))}
      </div>
      <section className="panel">
        <div className="panelTitle">
          <h2>Discrepancy scanner</h2>
          <span className="muted coverage">
            {s?.scanned ?? "—"} stocks scanned in the last hour
            {(s?.partial ?? 0) > 0 ? " · " + s?.partial + " partial" : ""}
          </span>
        </div>
        <div className="tabs" aria-label="Comparison modes">
          {modes.map((m) => (
            <button
              key={m.id}
              aria-pressed={mode === m.id}
              className={mode === m.id ? "active" : ""}
              onClick={() =>
                router.replace("/?mode=" + m.id, { scroll: false })
              }
            >
              <m.icon size={16} />
              {m.label}
            </button>
          ))}
        </div>
        {mode !== "exchange" ? (
          <Empty title="Coming soon">
            {mode === "issuer"
              ? "Cross-Issuer comparisons require verified instrument terms and share ratios."
              : "TradFi vs DeFi requires a licensed stock feed and verified market hours."}
          </Empty>
        ) : (
          <ScannerTable key={mode} mode={mode} />
        )}
      </section>
      <div className="notice">
        <Info size={16} />
        <span>
          Spreads use observed last-trade prices. Fees, slippage and transfer
          availability can affect execution.
        </span>
      </div>
    </>
  );
}
const optional = [
  ["priority", "Priority"],
  ["next", "Next update"],
  ["net", "Est. net"],
  ["duration", "Duration"],
  ["volume", "24h volume"],
  ["depth", "2% depth"],
  ["updated", "Updated"],
  ["trend", "1h trend"],
] as const;
export function Trend({ points }: { points: (number | null)[] }) {
  const nums = points.filter((x): x is number => x !== null);
  if (nums.length < 2)
    return (
      <span className="muted" title="Insufficient aligned history">
        —
      </span>
    );
  const min = Math.min(...nums),
    max = Math.max(...nums);
  const d = points
    .map((x, i) => {
      if (x === null) return "";
      const cmd = i > 0 && points[i - 1] !== null ? "L" : "M";
      return (
        cmd +
        (i / (points.length - 1)) * 66 +
        "," +
        (19 - ((x - min) / (max - min || 1)) * 17)
      );
    })
    .join(" ");
  return (
    <svg
      width="68"
      height="22"
      role="img"
      aria-label="One-hour observed spread trend"
    >
      <path d={d} stroke="var(--positive)" strokeWidth="1.6" fill="none" />
    </svg>
  );
}
function ScannerTable({ mode }: { mode: "exchange" | "issuer" }) {
  const router = useRouter();
  const [saved, setSaved] = useLocal<Filters>("filters." + mode, defaults);
  const f = {
    ...defaults,
    ...saved,
    quote: ["usd-coin", "tether"].includes(saved.quote) ? saved.quote : "",
  };
  const [cols, setCols] = useLocal<string[]>(
    "columns." + mode,
    optional.map((c) => c[0]),
  );
  const [watch] = useLocal<string[]>("routes", []);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState(f.q);
  useEffect(() => {
    const t = setTimeout(() => setQuery(f.q), 220);
    return () => clearTimeout(t);
  }, [f.q]);
  const set = (v: Filters) => {
    setPage(1);
    setSaved(v);
  };
  const quotes = useRead<{ id: string; symbol: string }[]>("quotes");
  const v = useRead<Venue[]>("venues");
  const params = new URLSearchParams({
    mode,
    page: String(page),
    pageSize: String(f.pageSize),
    q: query,
    exclude: f.exclude.join(","),
    groups: f.groups.join(","),
    priority: f.priority,
    issuer: f.issuer,
    quote: f.quote,
    hideLow: String(f.hideLow),
    sort: f.sort,
    dir: f.dir,
    minSpread: f.minSpread,
    minDepth: f.minDepth,
    minVolume: f.minVolume,
    minDuration: f.minDuration,
    age: f.age,
    status: f.status,
  });
  if (f.watch) params.set("ids", watch.join(","));
  const r = useRead<Page<Pair & { trend?: (number | null)[] }>>(
    "opportunities?" + params,
  );
  const rows = r.data?.items || [];
  const sort = (key: string, label: string) => (
    <button
      className="thButton"
      onClick={() =>
        set({
          ...f,
          sort: key,
          dir: f.sort === key && f.dir === "desc" ? "asc" : "desc",
        })
      }
    >
      {label}
      <ArrowDownUp size={11} />
    </button>
  );
  const visible = optional.filter(
    ([k]) => cols.includes(k) && (k !== "net" || mode === "exchange"),
  );
  const active =
    f.exclude.length +
    f.groups.length +
    [
      f.issuer,
      f.priority,
      f.quote,
      f.minSpread,
      f.minVolume,
      f.minDepth,
      f.minDuration,
      f.age,
      f.watch,
      f.hideLow,
      f.status !== "current",
    ].filter(Boolean).length;
  return (
    <>
      <div className="toolbar">
        <label className="search">
          <Search size={16} />
          <input
            aria-label="Search scanner"
            placeholder="Search stocks, tokens or venues…"
            value={f.q}
            onChange={(e) => set({ ...f, q: e.target.value })}
          />
        </label>
        <div className="toolActions">
          <DialogBox
            label="Scanner filters"
            trigger={
              <button className={"btn " + (active ? "selected" : "")}>
                <SlidersHorizontal size={15} />
                Filters{active ? " · " + active : ""}
              </button>
            }
          >
            <FilterPanel
              f={f}
              set={set}
              mode={mode}
              venues={v.data || []}
              quotes={quotes.data || []}
            />
          </DialogBox>
          <DialogBox
            label="Visible columns"
            trigger={
              <button className="btn">
                <Columns3 size={15} />
                Columns
              </button>
            }
          >
            {optional
              .filter(([k]) => mode === "exchange" || k !== "net")
              .map(([k, label]) => (
                <label className="checkRow" key={k}>
                  <input
                    type="checkbox"
                    checked={cols.includes(k)}
                    onChange={() =>
                      setCols(
                        cols.includes(k)
                          ? cols.filter((c) => c !== k)
                          : [...cols, k],
                      )
                    }
                  />
                  {label}
                </label>
              ))}
          </DialogBox>
        </div>
      </div>
      {active > 0 && (
        <div className="filterChips" aria-label="Active filters">
          {Object.entries(f).flatMap(([key, value]) => {
            if (
              ![
                "issuer",
                "priority",
                "quote",
                "exclude",
                "groups",
                "minSpread",
                "minDepth",
                "minVolume",
                "minDuration",
                "age",
                "watch",
                "hideLow",
                "status",
              ].includes(key) ||
              !value ||
              value === "current"
            )
              return [];
            return (Array.isArray(value) ? value : [String(value)]).map((v) => (
              <button
                key={key + v}
                onClick={() =>
                  set({
                    ...f,
                    [key]: Array.isArray(value)
                      ? value.filter((x) => x !== v)
                      : defaults[key as keyof Filters],
                  })
                }
                aria-label={"Remove " + key + " " + v}
              >
                {key} · {issuerNames[v] ?? v} ×
              </button>
            ));
          })}
        </div>
      )}
      <div className="tableScroll">
        <table className="scannerTable">
          <thead>
            <tr>
              <th aria-label="Watchlist">☆</th>
              <th>{sort("asset", "Asset")}</th>
              <th>Pair / Route</th>
              <th>
                {sort(
                  "spread",
                  mode === "exchange" ? "Gross spread" : "Reference spread",
                )}
              </th>
              {visible.map(([k, l]) => (
                <th key={k}>{k === "trend" ? l : sort(k, l)}</th>
              ))}
              <th aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const net = estimate(row.spread, f.capital, f.cost, f.fixed);
              return (
                <tr
                  key={row.id}
                  data-tier={
                    mode === "exchange" &&
                    (row.routeTier === "HOT" || row.routeTier === "WARM")
                      ? row.routeTier
                      : undefined
                  }
                  onClick={() => router.push("/opportunities/" + row.id)}
                >
                  <td>
                    <StarButton id={row.id} kind="routes" />
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <AssetName
                      {...row}
                      id={row.asset}
                      priority={mode === "exchange" ? row.routeTier : null}
                    />
                  </td>
                  <td className="pairCell">
                    <LegLine l={row.low} issuer={mode === "issuer"} />
                    <LegLine l={row.high} issuer={mode === "issuer"} />
                  </td>
                  <td className="positive numeric">
                    +{pct(row.spread)}{" "}
                    {lowVolume(row.low.volume, row.high.volume) && (
                      <span
                        className="volumeFlag"
                        tabIndex={0}
                        aria-label={volumeWarning}
                      >
                        ⚠<span role="tooltip">{volumeWarning}</span>
                      </span>
                    )}
                  </td>
                  {visible.map(([k]) => (
                    <td key={k} className="numeric">
                      {k === "priority" ? (
                        (row.routeTier ?? "—")
                      ) : k === "next" ? (
                        <Countdown due={row.nextDueAt} />
                      ) : k === "net" ? (
                        pct(net?.pct)
                      ) : k === "duration" ? (
                        duration(row.since, row.seen)
                      ) : k === "volume" ? (
                        money(row.volume, true)
                      ) : k === "depth" ? (
                        money(row.depth, true)
                      ) : k === "trend" ? (
                        <Trend points={row.trend || []} />
                      ) : (
                        <>
                          <small>{stamp(row.seen)}</small>
                          <em>
                            {row.closed
                              ? "Closed"
                              : f.status === "stale"
                                ? "Stale"
                                : row.partial
                                  ? "Partial"
                                  : mode === "issuer"
                                    ? "Reference"
                                    : "Indicative"}
                          </em>
                        </>
                      )}
                    </td>
                  ))}
                  <td>
                    <Link
                      aria-label={"Details for " + row.symbol}
                      href={"/opportunities/" + row.id}
                    >
                      <ChevronRight size={16} />
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <Empty
          title={
            r.isLoading
              ? "Loading market snapshot"
              : r.isError
                ? "Snapshot unavailable"
                : r.data?.coverage === "pending"
                  ? pendingCoverage
                  : "No matching discrepancies"
          }
        >
          {r.isError ? (
            <button className="textBtn" onClick={() => r.refetch()}>
              <RefreshCw size={13} /> Retry
            </button>
          ) : r.data?.coverage === "pending" ? (
            "Verified stock and market observations will appear here when coverage is available."
          ) : active || query ? (
            "Adjust the filters to see more comparisons."
          ) : (
            <>
              Qualifying spreads appear here when fresh observations match
              across eligible venues.
              {f.status === "current" && (
                <button
                  className="textBtn"
                  onClick={() => set({ ...f, status: "stale" })}
                >
                  View stale observations
                </button>
              )}
            </>
          )}
        </Empty>
      )}
      <Pager
        page={page}
        size={f.pageSize}
        total={r.data?.total || 0}
        setPage={setPage}
        setSize={(s) => set({ ...f, pageSize: s })}
      />
    </>
  );
}
