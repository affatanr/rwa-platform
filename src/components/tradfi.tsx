"use client";
import Decimal from "decimal.js";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownUp,
  ChevronRight,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type { Point, Venue } from "@/lib/model";
import type { StockPage, StockRow, StockSummary } from "@/lib/stock";
import { money, pct } from "@/lib/money";
import { lowVolume, volumeWarning } from "@/lib/quality";
import { defaults, FilterPanel, type Filters } from "./filters";
import { ColumnPicker } from "./columns";
import { Chart } from "./charts";
import {
  BackButton,
  DialogBox,
  Empty,
  MarketAttribution,
  OutLink,
  Pager,
  StarButton,
  StockLogo,
} from "./ui";
import { stamp, useLocal, useRead } from "./state";
import "./tradfi.css";

const optional = [
  ["updated", "Updated / status"],
  ["volume", "24h volume"],
  ["liquidity", "Pool liquidity"],
  ["trend", "1h trend"],
] as const;
const defaultColumns = ["updated", "volume", "liquidity", "trend"];
const sorts = [
  "asset",
  "reference",
  "token",
  "spread",
  "updated",
  "volume",
  "liquidity",
];
function signed(value: string | null) {
  return value === null ? "—" : (Number(value) > 0 ? "+" : "") + pct(value);
}
function Premium({ value }: { value: string | null }) {
  return (
    <span className="tradfiPremium">
      {signed(value)}
      <small>
        {value === null
          ? "Not comparable"
          : Number(value) > 0
            ? "Premium"
            : Number(value) < 0
              ? "Discount"
              : "At reference"}
      </small>
    </span>
  );
}
function Sparkline({ points }: { points: (number | null)[] }) {
  const nums = points.filter(
    (n): n is number => n !== null && Number.isFinite(n),
  );
  if (nums.length < 2)
    return (
      <span className="muted" title="Insufficient stored history">
        —
      </span>
    );
  const min = Math.min(...nums),
    max = Math.max(...nums);
  const d = points
    .map((n, i) =>
      n === null || !Number.isFinite(n)
        ? ""
        : `${i > 0 && points[i - 1] !== null ? "L" : "M"}${(i * 66) / (points.length - 1)},${19 - ((n - min) * 17) / (max - min || 1)}`,
    )
    .join(" ");
  return (
    <svg
      width="68"
      height="22"
      role="img"
      aria-label="One-hour signed premium or discount trend"
    >
      <path d={d} stroke="var(--muted)" strokeWidth="1.6" fill="none" />
    </svg>
  );
}
function MarketLabel({ row }: { row: StockRow }) {
  return (
    <span className="tradfiMarketLabel">
      <b>
        {row.leg.name} <span className="muted">{row.leg.kind}</span>
      </b>
      <small>
        {row.issuerName} · {row.leg.symbol}/{row.leg.quote}
      </small>
    </span>
  );
}
function Freshness({ row }: { row: StockRow }) {
  return (
    <>
      <time dateTime={row.leg.at} title={row.leg.at}>
        {stamp(row.leg.at)}
      </time>
      <small className={row.status === "Current" ? "" : "tradfiWarning"}>
        {row.status}
      </small>
    </>
  );
}
export function TradfiTable({
  onSnapshot,
}: {
  onSnapshot: (summary: StockSummary | undefined) => void;
}) {
  const router = useRouter();
  const [saved, setSaved] = useLocal<Filters>("filters.tradfi", defaults);
  const f: Filters = {
    ...defaults,
    ...saved,
    status: [
      "all",
      "Current",
      "Previous close",
      "Stale",
      "Delayed",
      "Unavailable",
    ].includes(saved.status)
      ? saved.status
      : "current",
    direction: ["premium", "discount"].includes(saved.direction)
      ? saved.direction
      : "",
    sort: sorts.includes(saved.sort) ? saved.sort : "spread",
  };
  const [columns, setColumns] = useLocal<string[]>(
    "columns.tradfi",
    defaultColumns,
  );
  const [order, setOrder] = useLocal<string[]>(
    "columnOrder.tradfi",
    defaultColumns,
  );
  const [page, setPage] = useState(1),
    [query, setQuery] = useState(f.q);
  useEffect(() => {
    const t = setTimeout(() => setQuery(f.q), 220);
    return () => clearTimeout(t);
  }, [f.q]);
  const set = (value: Filters) => {
    setPage(1);
    setSaved(value);
  };
  const venues = useRead<Venue[]>("venues");
  const params = new URLSearchParams({
    mode: "tradfi",
    page: String(page),
    pageSize: String(f.pageSize),
    q: query,
    exclude: f.exclude.join(","),
    groups: f.groups.join(","),
    issuer: f.issuer,
    quote: f.quote,
    minSpread: f.minSpread,
    minVolume: f.minVolume,
    minDepth: f.minDepth,
    status: f.status,
    direction: f.direction,
    sort: f.sort,
    dir: f.dir,
  });
  const r = useRead<StockPage>("opportunities?" + params);
  const data = r.isError ? undefined : r.data;
  useEffect(() => {
    onSnapshot(data?.summary);
  }, [data?.summary, onSnapshot]);
  if (data && page > 1 && (page - 1) * f.pageSize >= data.total) setPage(1);
  const visible = [...optional]
    .sort((a, b) => {
      const rank = (id: string) => {
        const n = order.indexOf(id);
        return n < 0
          ? order.length + optional.findIndex(([key]) => key === id)
          : n;
      };
      return rank(a[0]) - rank(b[0]);
    })
    .filter(([key]) => columns.includes(key));
  const activeKeys = [
    "issuer",
    "quote",
    "minSpread",
    "minVolume",
    "minDepth",
    "direction",
  ] as const;
  const active =
    f.exclude.length +
    f.groups.length +
    activeKeys.filter((key) => f[key]).length +
    Number(f.status !== "current");
  const heading = (key: string, label: string) => (
    <th
      key={key}
      aria-sort={
        f.sort === key ? (f.dir === "asc" ? "ascending" : "descending") : "none"
      }
    >
      <button
        className="thButton"
        title={
          key === "spread"
            ? "Highest premium first; click to show largest discount first"
            : undefined
        }
        onClick={() =>
          set({
            ...f,
            sort: key,
            dir: f.sort === key && f.dir === "desc" ? "asc" : "desc",
          })
        }
      >
        {label}
        {f.sort === key ? (
          <span aria-hidden="true">{f.dir === "asc" ? "↑" : "↓"}</span>
        ) : (
          <ArrowDownUp size={11} />
        )}
      </button>
    </th>
  );
  return (
    <>
      <div className="toolbar tradfiToolbar">
        <label className="search">
          <Search size={16} />
          <input
            aria-label="Search TradFi scanner"
            placeholder="Search stocks, tokens or venues…"
            value={f.q}
            onChange={(e) => set({ ...f, q: e.target.value })}
          />
        </label>
        <div className="toolActions">
          <select
            aria-label="Premium / discount sorting"
            value={f.sort === "spread" ? f.dir : "other"}
            onChange={(e) => set({ ...f, sort: "spread", dir: e.target.value })}
          >
            {f.sort !== "spread" && (
              <option value="other" disabled>
                Custom sort
              </option>
            )}
            <option value="desc">Highest premium</option>
            <option value="asc">Largest discount</option>
          </select>
          <DialogBox
            label="TradFi scanner filters"
            trigger={
              <button className={"btn " + (active ? "selected" : "")}>
                <SlidersHorizontal size={15} />
                Filters{active ? " · " + active : ""}
              </button>
            }
          >
            <FilterPanel
              mode="tradfi"
              f={f}
              set={set}
              venues={venues.data || []}
              quotes={[
                { id: "usd-coin", symbol: "USDC" },
                { id: "tether", symbol: "USDT" },
              ]}
            />
          </DialogBox>
          <ColumnPicker
            columns={optional}
            defaults={defaultColumns}
            enabled={columns}
            setEnabled={setColumns}
            order={order}
            setOrder={setOrder}
          />
        </div>
      </div>
      {active > 0 && (
        <div className="filterChips" aria-label="Active filters">
          {activeKeys
            .filter((key) => f[key])
            .map((key) => (
              <button
                key={key}
                aria-label={"Remove " + key + " filter"}
                onClick={() => set({ ...f, [key]: defaults[key] })}
              >
                {key === "minDepth" ? "Min. liquidity" : key} · {f[key]} ×
              </button>
            ))}
          {f.status !== "current" && (
            <button onClick={() => set({ ...f, status: "current" })}>
              {f.status === "all" ? "All observations" : f.status} ×
            </button>
          )}
          {f.exclude.length + f.groups.length > 0 && (
            <button onClick={() => set({ ...f, exclude: [], groups: [] })}>
              Venue filters ×
            </button>
          )}
        </div>
      )}
      <MarketAttribution context="tradfi" />
      <div className="tableScroll">
        <table className="scannerTable tradfiTable">
          <thead>
            <tr>
              <th aria-label="Watchlist">☆</th>
              {heading("asset", "Asset")}
              <th>Token market</th>
              {heading("reference", "Stock reference")}
              {heading("token", "Token price")}
              {heading("spread", "Premium / discount")}
              {visible.map(([key, label]) =>
                key === "trend" ? (
                  <th key={key}>{label}</th>
                ) : (
                  heading(key, label)
                ),
              )}
              <th aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {data?.items.map((row) => {
              const href =
                "/tradfi/" +
                encodeURIComponent(row.asset) +
                "?market=" +
                encodeURIComponent(row.id);
              return (
                <tr key={row.id} onClick={() => router.push(href)}>
                  <td>
                    <StarButton id={row.asset} kind="stocks" />
                  </td>
                  <td>
                    <Link
                      className="assetName"
                      href={href}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <StockLogo
                        image={row.image}
                        symbol={row.symbol}
                        size={30}
                      />
                      <span>
                        <b>{row.symbol}</b>
                        <small>{row.name}</small>
                      </span>
                    </Link>
                  </td>
                  <td>
                    <MarketLabel row={row} />
                  </td>
                  <td className="numeric">
                    {money(row.reference?.price)}
                    <small>
                      {row.reference
                        ? (row.reference.kind === "IEX close"
                            ? "Previous IEX close"
                            : row.reference.kind) + " · USD/share"
                        : "No stock reference"}
                    </small>
                    {row.reference && (
                      <small title={row.reference.at}>
                        {stamp(row.reference.at)}
                      </small>
                    )}
                  </td>
                  <td className="numeric">
                    {money(row.leg.price)}
                    <small>USD/token</small>
                  </td>
                  <td className="numeric">
                    <Premium value={row.premium} />
                  </td>
                  {visible.map(([key]) => (
                    <td key={key} className="numeric" data-column={key}>
                      {key === "updated" ? (
                        <Freshness row={row} />
                      ) : key === "volume" ? (
                        <>
                          {money(row.leg.volume, true)}
                          {lowVolume(row.leg.volume) && (
                            <small
                              className="tradfiWarning"
                              title={volumeWarning}
                            >
                              Low volume
                            </small>
                          )}
                          {row.leg.volume === null && (
                            <small>Unknown volume</small>
                          )}
                        </>
                      ) : key === "liquidity" ? (
                        money(row.leg.liquidity, true)
                      ) : (
                        <Sparkline points={row.trend} />
                      )}
                    </td>
                  ))}
                  <td>
                    <Link
                      href={href}
                      aria-label={
                        "TradFi comparison for " +
                        row.symbol +
                        " on " +
                        row.leg.name
                      }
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
      {!data?.items.length && (
        <Empty
          title={
            r.isLoading
              ? "Loading stock comparisons…"
              : r.isError
                ? "Stock comparisons unavailable"
                : data?.summary?.enabled === false
                  ? "Stock reference feed unavailable"
                  : "No matching stock comparisons"
          }
        >
          {r.isError
            ? r.error?.message
            : data?.summary?.enabled === false
              ? "Stock reference display rights are not enabled."
              : "Try adjusting your filters. Missing or stale references can be included with All observations."}
        </Empty>
      )}
      <Pager
        page={page}
        size={f.pageSize}
        total={data?.total || 0}
        setPage={setPage}
        setSize={(pageSize) => set({ ...f, pageSize })}
      />
    </>
  );
}

function History({ id, row }: { id: string; row: StockRow }) {
  const [range, setRange] = useState("24h");
  const path =
    "tradfi/" +
    encodeURIComponent(id) +
    "/history?market=" +
    encodeURIComponent(row.id) +
    "&range=" +
    range;
  const r = useRead<{ points: Point[] }>(path);
  const points = r.isError ? [] : r.data?.points || [];
  return (
    <section className="panel padded">
      <div className="panelTitle">
        <h2>Observed price history</h2>
        <div className="inline">
          {["1h", "24h", "7d", "30d"].map((v) => (
            <button
              key={v}
              className="btn"
              aria-pressed={range === v}
              onClick={() => setRange(v)}
            >
              {v.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <p className="subtitle">
        Reported USD per share vs USD per token · Unit equivalence unverified.{" "}
        {range === "7d" || range === "30d"
          ? "Hourly observations."
          : "Stored observations."}{" "}
        Missing values remain gaps.
      </p>
      {points.some((p) => p.low !== null || p.high !== null) ? (
        <>
          <Chart
            points={points}
            sync={path}
            observations={{
              series: [
                {
                  label: "Stock · USD/share",
                  color: "#e96612",
                  values: points.map((p) => p.low),
                },
                {
                  label: "Token · USD/token",
                  color: "#6366f1",
                  values: points.map((p) => p.high),
                },
              ],
              captions: points.map(
                (p) =>
                  `${new Date(p.time).toISOString()} · Stock ${money(p.low)} USD/share ${p.previousClose ? "(previous close) " : p.stockBar ? "(IEX bar, start) " : ""}${p.lowTime ? new Date(p.lowTime).toISOString() : ""} · Token ${money(p.high)} USD/token ${p.highTime ? new Date(p.highTime).toISOString() : ""}`,
              ),
            }}
          />
          <h2>Signed premium / discount</h2>
          {points.some((p) => p.spread !== null) ? (
            <Chart
              points={points}
              spread
              sync={path}
              observations={{
                series: [
                  {
                    label: "Premium / discount",
                    color: "#64748b",
                    values: points.map((p) => p.spread),
                  },
                ],
                captions: points.map(
                  (p) =>
                    `${new Date(p.time).toISOString()} · ${p.previousClose ? "Previous close · " : ""}Premium / discount ${p.spread === null ? "—" : signed(String(p.spread))}`,
                ),
              }}
            />
          ) : (
            <p className="subtitle">
              No comparable premium observations in this range.
            </p>
          )}
          <MarketAttribution context="tradfi" />
        </>
      ) : (
        <Empty
          title={
            r.isLoading
              ? "Loading history…"
              : r.isError
                ? "History unavailable"
                : "No stored history"
          }
        >
          Historical observations appear when reference display and retention
          rights permit.
        </Empty>
      )}
    </section>
  );
}
type MarketSort = "lowest" | "highest" | "premium" | "discount";
function AvailableMarkets({
  items,
  selected,
  select,
}: {
  items: StockRow[];
  selected: string;
  select: (id: string) => void;
}) {
  const [sort, setSort] = useState<MarketSort>("lowest");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  // Market IDs include pool identity; only identical IDs are deduplicated.
  const rows = [...new Map(items.map((item) => [item.id, item])).values()];
  const numeric = (value: string | null) =>
    value !== null && value.trim() !== "" && Number.isFinite(Number(value))
      ? new Decimal(value)
      : null;
  rows.sort((a, b) => {
    const premium = sort === "premium" || sort === "discount";
    const av = numeric(premium ? a.premium : a.leg.price);
    const bv = numeric(premium ? b.premium : b.leg.price);
    if (av === null || bv === null)
      return av === bv ? a.id.localeCompare(b.id) : av === null ? 1 : -1;
    const delta =
      sort === "highest" || sort === "premium" ? bv.cmp(av) : av.cmp(bv);
    return delta || a.id.localeCompare(b.id);
  });
  const currentPage = Math.min(
    page,
    Math.max(1, Math.ceil(rows.length / size)),
  );
  return (
    <section
      className="panel tradfiMarkets"
      aria-labelledby="available-markets-title"
    >
      <div className="tradfiMarketsHeading">
        <div>
          <h2 id="available-markets-title">Available Token Markets</h2>
          <p className="subtitle">
            {rows.length} stored markets · Raw USD/token prices. Premium /
            discount is indicative; economic unit equivalence is unverified.
          </p>
        </div>
        <label>
          Sort markets
          <select
            aria-label="Sort token markets"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as MarketSort);
              setPage(1);
            }}
          >
            <option value="lowest">Lowest token price</option>
            <option value="highest">Highest token price</option>
            <option value="premium">Highest premium</option>
            <option value="discount">Largest discount</option>
          </select>
        </label>
      </div>
      <MarketAttribution context="tradfi" />
      <div
        className="tableScroll"
        role="region"
        aria-label="Available token markets"
        tabIndex={0}
      >
        <table className="scannerTable tradfiMarketsTable">
          <thead>
            <tr>
              <th>Issuer / token</th>
              <th>Exchange / type</th>
              <th>Trading pair / pool</th>
              <th
                aria-sort={
                  sort === "lowest"
                    ? "ascending"
                    : sort === "highest"
                      ? "descending"
                      : "none"
                }
              >
                <button
                  className="thButton"
                  onClick={() => {
                    setSort(sort === "lowest" ? "highest" : "lowest");
                    setPage(1);
                  }}
                >
                  Token price (USD){" "}
                  {sort === "lowest" ? "↑" : sort === "highest" ? "↓" : ""}
                </button>
              </th>
              <th
                aria-sort={
                  sort === "discount"
                    ? "ascending"
                    : sort === "premium"
                      ? "descending"
                      : "none"
                }
              >
                <button
                  className="thButton"
                  onClick={() => {
                    setSort(sort === "premium" ? "discount" : "premium");
                    setPage(1);
                  }}
                >
                  Premium / discount{" "}
                  {sort === "discount" ? "↑" : sort === "premium" ? "↓" : ""}
                </button>
              </th>
              <th>24h volume</th>
              <th>Pool liquidity</th>
              <th>Last trade / status</th>
              <th>Market link</th>
            </tr>
          </thead>
          <tbody>
            {rows
              .slice((currentPage - 1) * size, currentPage * size)
              .map((item) => (
                <tr
                  key={item.id}
                  data-market-id={item.id}
                  className={item.id === selected ? "tradfiSelectedMarket" : ""}
                  onClick={(event) => {
                    if (!(event.target as HTMLElement).closest("a, button"))
                      select(item.id);
                  }}
                >
                  <td>
                    <button
                      className="tradfiMarketChoice"
                      aria-pressed={item.id === selected}
                      aria-label={`Select ${item.issuerName} ${item.leg.symbol} on ${item.leg.name}${item.leg.pool ? " pool " + item.leg.pool : ""}`}
                      onClick={() => select(item.id)}
                    >
                      <b>{item.issuerName}</b>
                      <small>
                        {item.leg.symbol}
                        {item.id === selected ? " · Selected" : ""}
                      </small>
                    </button>
                  </td>
                  <td>
                    {item.leg.name}
                    <small>{item.leg.kind}</small>
                  </td>
                  <td>
                    {item.leg.symbol}/{item.leg.quote}
                    {item.leg.pool && (
                      <small className="tradfiPool" title={item.leg.pool}>
                        Pool {item.leg.pool}
                      </small>
                    )}
                  </td>
                  <td className="numeric">
                    {money(item.leg.price)}
                    <small>Raw USD/token</small>
                  </td>
                  <td className="numeric">
                    <Premium value={item.premium} />
                  </td>
                  <td className="numeric">
                    {money(item.leg.volume, true)}
                    {lowVolume(item.leg.volume) && (
                      <small className="tradfiWarning" title={volumeWarning}>
                        Low volume
                      </small>
                    )}
                  </td>
                  <td className="numeric">
                    {item.leg.kind === "DEX"
                      ? money(item.leg.liquidity, true)
                      : "—"}
                  </td>
                  <td>
                    <Freshness row={item} />
                    {item.leg.flag && (
                      <small className="tradfiWarning">Provider flagged</small>
                    )}
                  </td>
                  <td>
                    <OutLink url={item.leg.url}>View market</OutLink>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <Pager
        page={currentPage}
        size={size}
        total={rows.length}
        setPage={setPage}
        setSize={(value) => {
          setSize(value);
          setPage(1);
        }}
      />
    </section>
  );
}
export function TradfiDetail({ id, market }: { id: string; market?: string }) {
  const router = useRouter();
  const r = useRead<StockPage>("tradfi/" + encodeURIComponent(id));
  const data = r.isError ? undefined : r.data;
  const items = [
    ...new Map((data?.items || []).map((item) => [item.id, item])).values(),
  ];
  const row = market ? items.find((item) => item.id === market) : items[0];
  const selectMarket = (value: string) =>
    router.replace(
      "/tradfi/" +
        encodeURIComponent(id) +
        "?market=" +
        encodeURIComponent(value),
      { scroll: false },
    );
  const back = (
    <BackButton href="/?mode=tradfi">TradFi vs DeFi scanner</BackButton>
  );
  if (!row || !data)
    return (
      <div className="detailEmpty">
        {back}
        <Empty
          title={
            r.isLoading
              ? "Loading stock comparison…"
              : data?.summary?.enabled === false
                ? "Stock reference feed unavailable"
                : "Stock comparison unavailable"
          }
        >
          {r.error?.message ||
            (market && items.length
              ? "This market is unavailable. Choose another observed market for this stock."
              : "No eligible stored comparison is available for this stock.")}
        </Empty>
        {items.length ? (
          <div className="inline">
            {items.map((item) => (
              <Link
                className="btn"
                key={item.id}
                href={
                  "/tradfi/" +
                  encodeURIComponent(id) +
                  "?market=" +
                  encodeURIComponent(item.id)
                }
              >
                {item.issuerName} · {item.leg.name}
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    );
  return (
    <div className="tradfiDetail">
      {back}
      <div className="titleRow">
        <div className="detailStockIdentity">
          <StockLogo image={row.image} symbol={row.symbol} />
          <div>
            <h1>
              {row.name} <small>{row.symbol}</small>
            </h1>
            <p className="subtitle">
              Stock session: {data.summary.session} · {row.status}
            </p>
          </div>
        </div>
        <StarButton id={row.asset} kind="stocks" />
      </div>
      <div className="tradfiMarketSelect">
        <label>
          Token market{" "}
          <select
            aria-label="Token market"
            value={row.id}
            onChange={(e) => selectMarket(e.target.value)}
          >
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.issuerName} · {item.leg.name} · {item.leg.symbol}/
                {item.leg.quote}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="detailGrid">
        <section className="panel padded">
          <h2>Stock reference</h2>
          <strong className="big tradfiPrice">
            {money(row.reference?.price)} <small>USD/share</small>
          </strong>
          <p className="subtitle">
            {row.reference
              ? "Alpaca · " + row.reference.kind
              : "No reference available"}
          </p>
          {row.reference && (
            <p className="subtitle">
              {row.reference.kind === "IEX close"
                ? "Session close"
                : "Last trade"}{" "}
              ·{" "}
              <time dateTime={row.reference.at}>{stamp(row.reference.at)}</time>
            </p>
          )}
        </section>
        <section className="panel padded">
          <h2>Token market</h2>
          <strong className="big tradfiPrice">
            {money(row.leg.price)} <small>USD/token</small>
          </strong>
          <MarketLabel row={row} />
          <p className="subtitle">
            Last trade ·{" "}
            <time dateTime={row.leg.at} title={row.leg.at}>
              {stamp(row.leg.at)}
            </time>{" "}
            {lowVolume(row.leg.volume) && (
              <small className="tradfiWarning" title={volumeWarning}>
                Low volume
              </small>
            )}
          </p>
          <OutLink url={row.leg.url}>View market</OutLink>
        </section>
      </div>
      <div className="metrics tradfiMetrics">
        {[
          {
            label: "Premium / discount",
            value: <Premium value={row.premium} />,
          },
          { label: "24h token volume", value: money(row.leg.volume, true) },
          { label: "Pool liquidity", value: money(row.leg.liquidity, true) },
          { label: "1h trend", value: <Sparkline points={row.trend} /> },
        ].map(({ label, value }) => (
          <section className="metric" key={label}>
            <div>{label}</div>
            <strong>{value}</strong>
          </section>
        ))}
      </div>
      <AvailableMarkets
        key={id}
        items={items}
        selected={row.id}
        select={selectMarket}
      />
      <History id={id} row={row} />
    </div>
  );
}
