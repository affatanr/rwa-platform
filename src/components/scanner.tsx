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
import { ColumnPicker } from "./columns";
import { Badge } from "./primitives/badge";
import { lowVolume, volumeWarning } from "@/lib/quality";
import { defaults, FilterPanel, type Filters } from "./filters";
import { AssetName, DialogBox, Empty, Pager, StarButton } from "./ui";
import { duration, stamp, useLocal, useRead, pendingCoverage } from "./state";
import type { Leg, Mode, Page, Pair, Summary, Venue } from "@/lib/model";
import type { IssuerComparison, IssuerPage } from "@/lib/cross-types";
import "./issuer-scanner.css";
import { money, pct, estimate } from "@/lib/money";
export function LegLine({
  l,
  issuer,
  native = false,
}: {
  l: Leg & { issuerName?: string };
  issuer?: boolean;
  native?: boolean;
}) {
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
          {issuer
            ? (l.issuerName ?? issuerNames[l.issuer] ?? l.issuer) + " · "
            : ""}
          {l.symbol}/{l.quote.length > 14 ? l.quote.slice(0, 5) + "…" : l.quote}
        </small>
      </span>
      <strong>
        {native ? nativePrice(l.nativePrice, l.quote) : money(l.price)}
      </strong>
    </div>
  );
}
import { Countdown, issuerNames } from "./priority";
const modes = [
  { id: "exchange", label: "Exchange Arbitrage", icon: ArrowLeftRight },
  { id: "issuer", label: "Cross-Issuer", icon: GitCompareArrows },
  { id: "tradfi", label: "TradFi vs DeFi", icon: Landmark },
] as const;
type IssuerSummary = IssuerPage["summary"];
type IssuerSnapshot = { summary?: IssuerSummary; error: boolean };
function nativePrice(value: string | undefined, quote: string) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return (
    Number(value).toLocaleString("en-US", { maximumFractionDigits: 6 }) +
    " " +
    quote
  );
}
export function Scanner() {
  const params = useSearchParams(),
    router = useRouter();
  const mode: Mode =
    modes.find((m) => m.id === params.get("mode"))?.id || "exchange";
  const [issuerSnapshot, setIssuerSnapshot] = useState<IssuerSnapshot>({
    error: false,
  });
  const summary = useRead<Summary>("overview", mode !== "issuer");
  const s = summary.data;
  const metrics =
    mode === "issuer"
      ? [
          {
            label: "Compared stocks",
            val: issuerSnapshot.summary?.stocks,
            icon: Layers3,
            sub: "Distinct listed equities",
          },
          {
            label: "Active issuers",
            val: issuerSnapshot.summary?.issuers,
            icon: GitCompareArrows,
            sub: "Distinct token issuers in this view",
          },
          {
            label: "Max. discrepancy",
            val: pct(issuerSnapshot.summary?.highest),
            icon: ChartNoAxesCombined,
            sub: "Raw prices · unnormalized",
          },
          {
            label: "Markets",
            val: issuerSnapshot.summary?.markets,
            icon: Network,
            sub: "Eligible observed spot markets",
          },
        ]
      : [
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
          {(mode === "issuer" ? issuerSnapshot.error : summary.isError)
            ? "Snapshot unavailable"
            : mode !== "issuer" && s?.coverage === "pending"
              ? pendingCoverage
              : mode === "issuer" && !issuerSnapshot.summary?.asOf
                ? issuerSnapshot.summary
                  ? "No fresh matches"
                  : "Checking coverage…"
                : stamp(
                    mode === "issuer" ? issuerSnapshot.summary?.asOf : s?.asOf,
                  )}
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
          {mode !== "issuer" && (
            <span className="muted coverage">
              {s?.scanned ?? "—"} stocks scanned in the last hour
              {(s?.partial ?? 0) > 0 ? " · " + s?.partial + " partial" : ""}
            </span>
          )}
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
        {mode === "tradfi" ? (
          <Empty title="Coming soon">
            TradFi vs DeFi requires a licensed stock feed and verified market
            hours.
          </Empty>
        ) : (
          <ScannerTable
            key={mode}
            mode={mode}
            onIssuerSnapshot={setIssuerSnapshot}
          />
        )}
      </section>
      <div className="notice" role="note">
        {mode !== "issuer" && <Info size={16} />}
        <span>
          {mode === "issuer"
            ? "Indicative, unnormalized prices. Different issuer products are not interchangeable."
            : "Spreads use observed last-trade prices. Fees, slippage and transfer availability can affect execution."}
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
const issuerDefaults = ["updated", "issuerCount", "marketCount", "volume"];
const issuerOptional = [
  ["updated", "Updated"],
  ["issuerCount", "Issuers"],
  ["sampled", "Duration"],
  ["trend", "1h trend"],
  ["marketCount", "Markets"],
  ["volume", "24h volume"],
  ["depth", "2% depth"],
  ["priority", "Priority"],
  ["next", "Next update"],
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
function ScannerTable({
  mode,
  onIssuerSnapshot,
}: {
  mode: "exchange" | "issuer";
  onIssuerSnapshot: (snapshot: IssuerSnapshot) => void;
}) {
  const options = mode === "issuer" ? issuerOptional : optional;
  const router = useRouter();
  const [saved, setSaved] = useLocal<Filters>("filters." + mode, defaults);
  const f = {
    ...defaults,
    ...(mode === "issuer"
      ? (Object.fromEntries(
          Object.keys(defaults).map((key) => [
            key,
            saved[key as keyof Filters] ?? defaults[key as keyof Filters],
          ]),
        ) as Filters)
      : saved),
    quote: ["usd-coin", "tether"].includes(saved.quote) ? saved.quote : "",
    ...(mode === "issuer"
      ? {
          minDuration: "",
          direction: "",
          priority: "",
          hideLow: false,
          age: "",
          status: "current",
          watch: false,
          sort: [
            "asset",
            "spread",
            "issuerCount",
            "marketCount",
            "volume",
            "depth",
            "priority",
            "next",
            "updated",
            "sampled",
          ].includes(saved.sort)
            ? saved.sort
            : "spread",
        }
      : {}),
  };
  const [cols, setCols] = useLocal<string[]>(
    "columns." + mode,
    mode === "issuer" ? issuerDefaults : options.map((c) => c[0]),
  );
  const [columnOrder, setColumnOrder] = useLocal<string[]>(
    "columnOrder." + mode,
    options.map(([id]) => id),
  );
  // Remove retired Cross-Issuer settings while leaving Exchange preferences intact.
  useEffect(() => {
    if (mode !== "issuer") return;
    if (JSON.stringify(saved) !== JSON.stringify(f)) setSaved(f);
    const valid = options.map(([id]) => id as string);
    const migrated = columnOrder.includes("issuerCount");
    const cleanCols = [
      ...new Set([
        ...(migrated ? [] : ["updated", "issuerCount"]),
        ...cols.filter((id) => valid.includes(id)),
      ]),
    ];
    const cleanOrder = [
      ...new Set([
        ...(migrated ? [] : ["updated", "issuerCount"]),
        ...columnOrder.filter((id) => valid.includes(id)),
      ]),
    ];
    if (JSON.stringify(cleanCols) !== JSON.stringify(cols)) setCols(cleanCols);
    if (JSON.stringify(cleanOrder) !== JSON.stringify(columnOrder))
      setColumnOrder(cleanOrder);
  });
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
  const quotes = useRead<{ id: string; symbol: string }[]>(
    "quotes",
    mode !== "issuer",
  );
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
  if (mode === "issuer") {
    for (const key of ["minDuration", "age", "status", "priority", "hideLow"])
      params.delete(key);
    if (
      cols.includes("trend") ||
      cols.includes("sampled") ||
      f.sort === "sampled"
    )
      params.set("history", "1");
  } else if (f.watch) params.set("ids", watch.join(","));
  const r = useRead<
    Page<(Pair & { trend?: (number | null)[] }) | IssuerComparison> & {
      summary?: IssuerSummary;
      issuers?: { id: string; name: string }[];
    }
  >("opportunities?" + params);
  const rows = mode === "issuer" && r.isError ? [] : r.data?.items || [];
  // A refresh can expire the whole last page. Reset before painting an
  // empty result, keeping any user filters intact.
  if (
    mode === "issuer" &&
    r.data &&
    page > 1 &&
    (page - 1) * f.pageSize >= r.data.total
  )
    setPage(1);
  useEffect(() => {
    if (mode === "issuer")
      onIssuerSnapshot({
        summary: r.isError ? undefined : r.data?.summary,
        error: r.isError,
      });
  }, [mode, onIssuerSnapshot, r.data?.summary, r.isError]);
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
      {mode === "issuer" && f.sort === key ? (
        <span aria-hidden="true">{f.dir === "asc" ? "↑" : "↓"}</span>
      ) : (
        <ArrowDownUp size={11} />
      )}
    </button>
  );
  const visible = [...options]
    .sort((a, b) => {
      const rank = (id: string) =>
        columnOrder.includes(id)
          ? columnOrder.indexOf(id)
          : options.findIndex(([key]) => key === id) + columnOrder.length;
      return rank(a[0]) - rank(b[0]);
    })
    .filter(([k]) => cols.includes(k) && (k !== "net" || mode === "exchange"));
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
              mode={mode}
              issuers={r.data?.issuers}
              f={f}
              set={set}
              venues={v.data || []}
              quotes={
                mode === "issuer"
                  ? [
                      { id: "usd-coin", symbol: "USDC" },
                      { id: "tether", symbol: "USDT" },
                    ]
                  : quotes.data || []
              }
            />
          </DialogBox>
          <ColumnPicker
            columns={options}
            defaults={mode === "issuer" ? issuerDefaults : undefined}
            enabled={cols}
            setEnabled={setCols}
            order={columnOrder}
            setOrder={setColumnOrder}
          />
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
                {key} ·{" "}
                {key === "issuer"
                  ? v
                      .split(",")
                      .map(
                        (id) =>
                          r.data?.issuers?.find((issuer) => issuer.id === id)
                            ?.name ??
                          issuerNames[id] ??
                          id,
                      )
                      .join(", ")
                  : v}{" "}
                ×
              </button>
            ));
          })}
        </div>
      )}
      <div className="tableScroll">
        <table
          className={
            mode === "issuer" ? "scannerTable issuerTable" : "scannerTable"
          }
        >
          <thead>
            <tr>
              <th aria-label="Watchlist">☆</th>
              <th
                aria-sort={
                  f.sort === "asset"
                    ? f.dir === "asc"
                      ? "ascending"
                      : "descending"
                    : "none"
                }
              >
                {sort("asset", "Asset")}
              </th>
              <th>
                {mode === "issuer" ? "Issuer comparison" : "Pair / Route"}
              </th>
              <th
                aria-sort={
                  f.sort === "spread"
                    ? f.dir === "asc"
                      ? "ascending"
                      : "descending"
                    : "none"
                }
              >
                {sort(
                  "spread",
                  mode === "exchange" ? "Gross spread" : "Discrepancy",
                )}
              </th>
              {visible.map(([k, l]) => (
                <th
                  key={k}
                  data-column={k}
                  aria-sort={
                    f.sort === k
                      ? f.dir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  {k === "trend" ? l : sort(k, l)}
                </th>
              ))}
              <th aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const net =
                mode === "exchange"
                  ? estimate(row.spread, f.capital, f.cost, f.fixed)
                  : null;
              const issuerRow =
                row.mode === "issuer" && "issuerCount" in row ? row : null;
              const details =
                mode === "issuer"
                  ? "/cross-issuer/" +
                    encodeURIComponent(row.asset) +
                    "?quote=" +
                    encodeURIComponent(row.low.quoteId ?? "")
                  : "/opportunities/" + row.id;
              const renderValue = (k: string) =>
                k === "priority" ? (
                  ((mode === "issuer" ? row.assetTier : row.routeTier) ?? "—")
                ) : k === "issuerCount" ? (
                  issuerRow ? (
                    `${issuerRow.issuerCount}/${issuerRow.registeredIssuerCount}`
                  ) : (
                    "—"
                  )
                ) : k === "marketCount" ? (
                  (issuerRow?.marketCount ?? "—")
                ) : k === "next" ? (
                  <Countdown due={row.nextDueAt} />
                ) : k === "net" ? (
                  pct(net?.pct)
                ) : k === "sampled" ? (
                  issuerRow?.sampledMs ? (
                    <span title="Observed span of the selected markets in the last hour">
                      {Math.floor(issuerRow.sampledMs / 60000)}m{" "}
                      {Math.floor(issuerRow.sampledMs / 1000) % 60}s
                    </span>
                  ) : (
                    "—"
                  )
                ) : k === "duration" ? (
                  row.since ? (
                    duration(row.since, row.seen)
                  ) : (
                    "—"
                  )
                ) : k === "volume" ? (
                  mode === "issuer" ? (
                    <span title="Lower reported 24h volume of the two selected markets">
                      {money(row.volume, true)}
                    </span>
                  ) : (
                    money(row.volume, true)
                  )
                ) : k === "depth" ? (
                  money(row.depth, true)
                ) : k === "trend" ? (
                  <Trend points={"trend" in row ? row.trend || [] : []} />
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
                );
              return (
                <tr
                  key={row.id}
                  data-tier={
                    mode === "exchange" &&
                    (row.routeTier === "HOT" || row.routeTier === "WARM")
                      ? row.routeTier
                      : undefined
                  }
                  onClick={() => router.push(details)}
                >
                  <td>
                    <StarButton
                      id={mode === "issuer" ? row.asset : row.id}
                      kind={mode === "issuer" ? "stocks" : "routes"}
                    />
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <AssetName
                      {...row}
                      id={row.asset}
                      priority={mode === "exchange" ? row.routeTier : null}
                    />
                  </td>
                  <td className="pairCell">
                    {mode === "issuer" && (
                      <span className="sr-only">Lowest observed price</span>
                    )}
                    <LegLine
                      l={row.low}
                      issuer={mode === "issuer"}
                      native={mode === "issuer"}
                    />
                    {mode === "issuer" && (
                      <span className="sr-only">Highest observed price</span>
                    )}
                    <LegLine
                      l={row.high}
                      issuer={mode === "issuer"}
                      native={mode === "issuer"}
                    />
                  </td>
                  <td
                    className={
                      (mode === "exchange" ? "positive " : "") + "numeric"
                    }
                  >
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
                    <td key={k} data-column={k} className="numeric">
                      {renderValue(k)}
                    </td>
                  ))}
                  <td>
                    <Link
                      aria-label={"Details for " + row.symbol}
                      href={details}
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
          ) : mode === "issuer" && f.issuer && !f.issuer.includes(",") ? (
            "Select at least two issuers in Filters to compare prices."
          ) : active || query ? (
            "Adjust the filters to see more comparisons."
          ) : (
            <>
              {mode === "issuer"
                ? "Comparisons require fresh trades from different issuers for the same stock, share class and quote. Open a stock in Assets to see recorded history."
                : "Qualifying spreads appear here when fresh observations match across eligible venues."}
              {mode === "exchange" && f.status === "current" && (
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
