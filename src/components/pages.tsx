"use client";
import { useState } from "react";
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import Link from "next/link";
import {
  ArrowLeft,
  Search,
  Wallet,
  ArrowUpRight,
  Star,
  Share2,
  ChevronRight,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import Decimal from "decimal.js";
import { lowVolume, volumeWarning } from "@/lib/quality";
import { pendingCoverage, useRead, useLocal, stamp, duration } from "./state";
import { AssetName, Empty, Pager, StarButton, OutLink } from "./ui";
import { LegLine } from "./scanner";
import { useWallet } from "./wallet";
import { Chart } from "./charts";
import { estimate, money, pct } from "@/lib/money";
import type { IssuerPage } from "@/lib/cross-types";
import type { AssetRow, Leg, Page, Pair, Point, Token } from "@/lib/model";
function Heading({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="titleRow">
      <div>
        <h1>{title}</h1>
        <p className="subtitle">{children}</p>
      </div>
    </div>
  );
}
const catalogColumns: ColumnDef<AssetRow>[] = [
  { accessorKey: "symbol" },
  { accessorKey: "tokens" },
  { accessorKey: "venues" },
  { accessorKey: "price" },
  { accessorKey: "change" },
  { accessorKey: "cap" },
  { accessorKey: "volume" },
  { accessorKey: "spread" },
];
import { Countdown, IssuerOptions } from "./priority";
export function Assets() {
  "use no memo";
  const [q, setQ] = useState(""),
    [page, setPage] = useState(1),
    [size, setSize] = useState(25),
    [sort, setSort] = useState("cap"),
    [dir, setDir] = useState("desc");
  const [priority, setPriority] = useState(""),
    [issuer, setIssuer] = useState("");
  const r = useRead<Page<AssetRow>>(
    "assets?" +
      new URLSearchParams({
        q,
        priority,
        issuer,
        page: String(page),
        pageSize: String(size),
        sort,
        dir,
      }),
  );
  // Keep this mutable table instance local. Its methods are read only during this render.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: r.data?.items || [],
    columns: catalogColumns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (a) => a.id,
    manualPagination: true,
    manualSorting: true,
    rowCount: r.data?.total || 0,
    state: {
      pagination: { pageIndex: page - 1, pageSize: size },
      sorting: [{ id: sort, desc: dir === "desc" }],
    },
  });
  const rows = table.getRowModel().rows.map((r) => r.original);
  return (
    <>
      <Heading title="Stock catalog">
        Tokenized stocks with verified Solana mint mappings.
      </Heading>
      <section className="panel">
        <div className="toolbar">
          <label className="search">
            <Search size={16} />
            <input
              placeholder="Search assets…"
              aria-label="Search assets"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <select
            aria-label="Asset priority"
            value={priority}
            onChange={(e) => {
              setPriority(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All priorities</option>
            {["HOT", "WARM", "COLD", "ULTRA COLD", "DORMANT"].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <select
            aria-label="Asset issuer"
            value={issuer}
            onChange={(e) => {
              setIssuer(e.target.value);
              setPage(1);
            }}
          >
            <IssuerOptions />
          </select>
        </div>
        <div className="tableScroll">
          <table>
            <thead>
              <tr>
                <th>☆</th>
                {[
                  ["Asset", "symbol"],
                  ["Tokens / issuers", ""],
                  ["Venues", ""],
                  ["Tokenized price", "price"],
                  ["24h change", ""],
                  ["Tokenized market cap", "cap"],
                  ["24h volume", "volume"],
                  ["Max spread", "spread"],
                  ["Priority", ""],
                  ["Next update", ""],
                ].map(([name, key]) => (
                  <th key={name}>
                    {key ? (
                      <button
                        className="thButton"
                        onClick={() => {
                          setDir(
                            sort === key && dir === "desc" ? "asc" : "desc",
                          );
                          setSort(key);
                          setPage(1);
                        }}
                      >
                        {name} ↕
                      </button>
                    ) : (
                      name
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr
                  key={a.id}
                  data-tier={
                    ["HOT", "WARM"].includes(a.assetTier ?? "")
                      ? a.assetTier
                      : undefined
                  }
                >
                  <td>
                    <StarButton id={a.id} kind="stocks" />
                  </td>
                  <td>
                    <AssetName {...a} priority={a.assetTier} />
                  </td>
                  <td>
                    {a.tokens.length} /{" "}
                    {new Set(a.tokens.map((t) => t.issuer)).size}
                  </td>
                  <td>{a.venues}</td>
                  <td>{money(a.price)}</td>
                  <td
                    className={
                      Number(a.change) > 0
                        ? "positive"
                        : Number(a.change) < 0
                          ? "negative"
                          : undefined
                    }
                  >
                    {pct(a.change)}
                  </td>
                  <td>{money(a.cap, true)}</td>
                  <td>{money(a.volume, true)}</td>
                  <td>{pct(a.spread)}</td>
                  <td>{a.assetTier ?? "—"}</td>
                  <td>
                    <Countdown due={a.nextDueAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && (
          <Empty
            title={
              r.isLoading
                ? "Loading assets"
                : r.isError
                  ? "Catalog unavailable"
                  : r.data?.coverage === "pending"
                    ? pendingCoverage
                    : "No matching assets"
            }
          >
            {q || priority || issuer
              ? "Adjust the search, priority or issuer filter to see more stocks."
              : "Only verified tokenized stocks appear in the catalog."}
          </Empty>
        )}
        <Pager
          page={page}
          size={size}
          total={r.data?.total || 0}
          setPage={setPage}
          setSize={(n) => {
            setPage(1);
            setSize(n);
          }}
        />
      </section>
    </>
  );
}
function Copy({ value, label }: { value: string; label: string }) {
  const [message, set] = useState("");
  return (
    <button
      className="btn"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          set("Copied");
        } catch {
          set("Copy unavailable");
        }
      }}
    >
      <CopyIcon label={label} />
      {message || label}
    </button>
  );
}
function CopyIcon({ label }: { label: string }) {
  return label === "Share route" ? <Share2 size={14} /> : <CopyGlyph />;
}
function CopyGlyph() {
  return <span aria-hidden>⧉</span>;
}
function RouteLinks({ items }: { items: Pair[] }) {
  return (
    <div>
      {items.map((p) => (
        <div key={p.id} className="listing">
          <StarButton kind="routes" id={p.id} />
          <Link href={"/opportunities/" + p.id}>
            <b>{p.symbol}</b> · {p.low.name} → {p.high.name}
          </Link>
          <span className="positive">{pct(p.spread)}</span>
          <ChevronRight size={14} />
        </div>
      ))}
    </div>
  );
}
function RelatedIssuers({ id }: { id: string }) {
  const asset = encodeURIComponent(id);
  const { data, isLoading, isError } = useRead<IssuerPage>(
    "opportunities?asset=" + asset + "&mode=issuer",
  );
  if (isLoading) return <p role="status">Loading issuer comparisons…</p>;
  if (isError || !data?.items.length)
    return (
      <div className="listing">
        <span>
          {isError
            ? "Issuer comparisons are temporarily unavailable."
            : "No fresh comparison across two issuers in the same quote."}
        </span>
        <Link className="external" href={"/cross-issuer/" + asset}>
          View products and history <ChevronRight size={14} />
        </Link>
      </div>
    );
  return (
    <>
      {data.items.map((row) => (
        <div className="relatedIssuer" key={row.id}>
          <div>
            <LegLine l={row.low} issuer native />
            <LegLine l={row.high} issuer native />
          </div>
          <Link
            className="external"
            href={"/cross-issuer/" + asset + "?quote=" + row.low.quoteId}
          >
            {row.low.quote} discrepancy · {pct(row.spread)}{" "}
            <ChevronRight size={14} />
          </Link>
        </div>
      ))}
      <small>
        Indicative, unnormalized token prices. Different issuer products are not
        interchangeable.
      </small>
    </>
  );
}

export function AssetDetail({ id }: { id: string }) {
  const r = useRead<AssetRow & { markets: Leg[] }>(
    "assets/" + encodeURIComponent(id),
  );
  const chart = useRead<{
    prices: [number, number][];
    basis?: string;
    unit?: string;
  }>("assets/" + encodeURIComponent(id) + "/history");
  const [mode, setMode] = useState("exchange");
  const related = useRead<Page<Pair>>(
    "opportunities?asset=" + encodeURIComponent(id) + "&mode=" + mode,
    mode === "exchange",
  );
  const a = r.data;
  if (!a)
    return (
      <Empty
        title={
          r.isLoading
            ? "Loading asset"
            : r.error?.message === pendingCoverage
              ? pendingCoverage
              : "Asset unavailable"
        }
      >
        <Link href="/assets">Back to catalog</Link>
      </Empty>
    );
  const points = (chart.data?.prices || []).flatMap(([time, low], i, list) => {
    const p = { time, low, high: null, spread: null };
    return i && time - list[i - 1][0] > 3600000
      ? [{ ...p, time: time - 1000, low: null }, p]
      : [p];
  });
  return (
    <>
      <Link className="back" href="/assets">
        <ArrowLeft size={14} /> Stock catalog
      </Link>
      <div className="titleRow">
        <div>
          <h1>
            {a.name} <small>{a.symbol}</small>
          </h1>
          <p className="subtitle">
            Tokenized market aggregate · {stamp(a.source)}
          </p>
        </div>
        <StarButton id={id} kind="stocks" />
      </div>
      <div className="detailGrid">
        <section className="panel padded">
          <h2>Tokenized price</h2>
          <strong className="big">{money(a.price)}</strong>
          <small>
            {chart.data?.basis ?? "7-day aggregate token price · USD"}
          </small>
          {points.length ? (
            <Chart points={points} one unit={chart.data?.unit} />
          ) : (
            <p>Aggregate chart unavailable.</p>
          )}
        </section>
        <section className="panel padded">
          <h2>Solana instruments</h2>
          {a.tokens.map((t) => (
            <div className="instrument" key={t.mint}>
              <b>
                {t.symbol} · {t.issuerName}
              </b>
              <code>{t.mint}</code>
              <div className="inline">
                <a
                  className="external"
                  href={"https://explorer.solana.com/address/" + t.mint}
                  target="_blank"
                  rel="noreferrer"
                >
                  Explorer <ArrowUpRight size={13} />
                </a>
                <Copy label="Copy mint" value={t.mint} />
              </div>
              {!t.unit && <small>Share equivalence unverified</small>}
            </div>
          ))}
        </section>
      </div>
      <section className="panel padded">
        <h2>Observed markets</h2>
        {a.markets.map((l) => (
          <div className="listing" key={l.id}>
            <LegLine l={l} />
            <span>{stamp(l.at)}</span>
            <span>
              {l.flag
                ? "Flagged"
                : r.dataUpdatedAt - Date.parse(l.at) > 900000 ||
                    r.dataUpdatedAt - Date.parse(l.observed) >
                      Math.max(300000, l.interval * 2000)
                  ? "Stale"
                  : "Indicative"}
            </span>
            <OutLink url={l.url}>Venue</OutLink>
          </div>
        ))}
        {!a.markets.length && <p>No eligible market observations.</p>}
      </section>
      <section className="panel padded">
        <h2>Related comparisons</h2>
        <div className="tabs">
          {[
            ["exchange", "Exchange Arbitrage"],
            ["issuer", "Cross-Issuer"],
            ["tradfi", "TradFi vs DeFi"],
          ].map(([k, n]) => (
            <button
              className={mode === k ? "active" : ""}
              onClick={() => setMode(k)}
              key={k}
            >
              {n}
            </button>
          ))}
        </div>
        {mode === "issuer" ? (
          <RelatedIssuers id={id} />
        ) : mode !== "exchange" ? (
          <p className="muted">Coming soon</p>
        ) : related.data?.items.length ? (
          <RouteLinks items={related.data.items} />
        ) : (
          <p className="muted">No qualifying comparisons.</p>
        )}
      </section>
    </>
  );
}
function LegCard({ l, label }: { l: Leg; label: string }) {
  return (
    <section className="panel padded">
      <small>{label}</small>
      <h2>
        {l.name} <em>{l.kind}</em>
      </h2>
      <strong className="big">{money(l.price)}</strong>
      <p>
        {l.symbol}/{l.quote} · {l.issuer}
      </p>
      <code>{l.mint}</code>
      <dl>
        {l.nativePrice && (
          <>
            <dt>Last price in quote</dt>
            <dd>
              {Number(l.nativePrice).toLocaleString("en-US", {
                maximumSignificantDigits: 10,
              })}{" "}
              {l.quote}
            </dd>
          </>
        )}
        <dt>Last trade</dt>
        <dd>{stamp(l.at)}</dd>
        <dt>Venue fetch</dt>
        <dd>{stamp(l.fetched)}</dd>
        <dt>24h volume</dt>
        <dd>{money(l.volume, true)}</dd>
        {l.kind === "DEX" && (
          <>
            <dt>Verified pool liquidity</dt>
            <dd>{money(l.liquidity, true)}</dd>
          </>
        )}
        <dt>2% up / down depth</dt>
        <dd>
          {money(l.up, true)} / {money(l.down, true)}
        </dd>
        <dt>Transfer availability</dt>
        <dd>Unknown</dd>
      </dl>
      <OutLink url={l.url}>Open spot market</OutLink>
    </section>
  );
}
export function Detail({ id }: { id: string }) {
  const r = useRead<Pair>("opportunities/" + encodeURIComponent(id));
  const [range, setRange] = useState("1h");
  const h = useRead<{ points: Point[]; resolution: number }>(
    "opportunities/" + encodeURIComponent(id) + "/history?range=" + range,
  );
  const [cost, set] = useState(["", "", ""]);
  const p = r.data;
  if (!p)
    return (
      <Empty
        title={
          r.isLoading
            ? "Loading route"
            : r.error?.message === pendingCoverage
              ? pendingCoverage
              : "Route unavailable or expired"
        }
      >
        Closed routes are retained for 30 days.{" "}
        <Link href="/">Back to scanner</Link>
      </Empty>
    );
  const points = h.data?.points || [],
    spreads = points.flatMap((x) => (x.spread === null ? [] : [x.spread]));
  const net = estimate(p.spread, cost[0], cost[1], cost[2]);
  const stale = [p.low, p.high].some((l) => {
    const trade = r.dataUpdatedAt - Date.parse(l.at),
      observed = r.dataUpdatedAt - Date.parse(l.observed);
    return (
      !(
        trade >= -30000 &&
        trade <= 900000 &&
        observed >= -30000 &&
        observed <= Math.max(300000, 2000 * l.interval)
      ) ||
      (p.mode === "issuer" &&
        !(Date.parse(l.unit?.expires || "") > r.dataUpdatedAt))
    );
  });
  return (
    <>
      <Link className="back" href={"/?mode=" + p.mode}>
        <ArrowLeft size={14} /> Back to scanner
      </Link>
      <div className="titleRow">
        <div>
          <h1>{p.symbol} price comparison</h1>
          <p className="subtitle">
            {p.closed
              ? "Closed route"
              : stale
                ? "Stale observations"
                : p.mode === "issuer"
                  ? "Reference only"
                  : "Indicative same-token spread"}{" "}
            · {p.name}
          </p>
        </div>
        <div className="inline">
          <StarButton id={id} kind="routes" />
          <Copy
            label="Share route"
            value={typeof window !== "undefined" ? window.location.href : ""}
          />
        </div>
      </div>
      {lowVolume(p.low.volume, p.high.volume) && (
        <p className="volumeNotice">{volumeWarning}</p>
      )}
      <div className="detailGrid">
        <LegCard l={p.low} label="First leg" />
        <LegCard l={p.high} label="Second leg" />
      </div>
      <section className="panel padded">
        <div className="panelTitle">
          <h2>
            {p.mode === "issuer" ? "Reference" : "Gross"} spread ·{" "}
            {pct(p.spread)}
          </h2>
          <span>{money(p.difference)} per comparable unit</span>
        </div>
        <p className="muted">
          Observed duration {duration(p.since, p.seen)} · First seen{" "}
          {stamp(p.since)} · Last seen {stamp(p.seen)}
          {p.partial ? " · Partial scan" : ""}
        </p>
        <div className="tabs">
          {["1h", "24h", "7d"].map((v) => (
            <button
              key={v}
              onClick={() => setRange(v)}
              className={v === range ? "active" : ""}
            >
              {v.toUpperCase()}
            </button>
          ))}
        </div>
        {points.length ? (
          <>
            <p className="muted">
              {h.data?.resolution}s resolution · {spreads.length} aligned bucket
              closes · Min {pct(spreads.length ? Math.min(...spreads) : null)} /
              Avg{" "}
              {pct(
                spreads.length
                  ? spreads.reduce((a, b) => a + b, 0) / spreads.length
                  : null,
              )}{" "}
              / Max {pct(spreads.length ? Math.max(...spreads) : null)}
            </p>
            <h3>Comparable leg prices · {p.low.quote}</h3>
            <Chart
              points={points}
              unit={p.low.quote}
              sync={id}
              labels={[
                p.low.name + " · " + p.low.symbol + "/" + p.low.quote,
                p.high.name + " · " + p.high.symbol + "/" + p.high.quote,
              ]}
            />
            <h3>Signed spread · %</h3>
            <Chart points={points} spread sync={id} />
          </>
        ) : (
          <Empty title="No aligned history">
            History starts with recorded market observations. Missing intervals
            remain gaps.
          </Empty>
        )}
      </section>
      {p.mode === "exchange" && (
        <section className="panel padded">
          <h2>Estimate net spread</h2>
          <div className="fields">
            {[
              "Capital ($)",
              "Total proportional costs (%)",
              "Fixed costs ($)",
            ].map((n, i) => (
              <label className="field" key={n}>
                {n}
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={cost[i]}
                  onChange={(e) =>
                    set(cost.map((s, j) => (j === i ? e.target.value : s)))
                  }
                />
              </label>
            ))}
          </div>
          <div className="calcSummary">
            <span>
              Current gross spread <b>{pct(p.spread)}</b>
            </span>
            <span>
              Estimated gross profit <b>{money(net?.gross)}</b>
            </span>
            <span>
              Total estimated costs <b>{money(net?.costs)}</b>
            </span>
          </div>
          <p>
            Estimated net{" "}
            <b>
              {money(net?.usd)} · {pct(net?.pct)}
            </b>
          </p>
          <small>
            Based on entered costs and observed last trades. Execution and
            slippage are unverified.
          </small>
        </section>
      )}
    </>
  );
}
export function Watchlist() {
  const [stocks] = useLocal<string[]>("stocks", []),
    [routes] = useLocal<string[]>("routes", []),
    [q, setQ] = useState(""),
    [kind, setKind] = useState("stocks");
  const ids = kind === "stocks" ? stocks : routes;
  const result = useRead<{
    items: { id: string; label: string; status: string }[];
  }>("watchlist?kind=" + kind + "&ids=" + ids.join(","), ids.length > 0);
  const items = ids
    .map(
      (id) =>
        result.data?.items.find((x) => x.id === id) || {
          id,
          label: id,
          status: result.isLoading
            ? "Loading…"
            : result.isError
              ? "Temporarily unavailable"
              : result.data?.coverage === "pending"
                ? pendingCoverage
                : "Inactive or expired",
        },
    )
    .filter((i) => i.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <Heading title="Watchlist">
        Your saved stocks and routes, stored in this browser.
      </Heading>
      <section className="panel">
        <div className="tabs">
          {["stocks", "routes"].map((k) => (
            <button
              className={k === kind ? "active" : ""}
              key={k}
              onClick={() => setKind(k)}
            >
              {k === "stocks" ? "Stocks" : "Routes"} ·{" "}
              {k === "stocks" ? stocks.length : routes.length}
            </button>
          ))}
        </div>
        <div className="toolbar">
          <label className="search">
            <Search size={15} />
            <input
              aria-label="Search watchlist"
              placeholder="Search watchlist…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>
        {items.length ? (
          items.map((i) => (
            <div className="listing" key={i.id}>
              <StarButton
                id={i.id}
                kind={kind === "stocks" ? "stocks" : "routes"}
              />
              <Link
                href={
                  "/" +
                  (kind === "stocks" ? "assets" : "opportunities") +
                  "/" +
                  encodeURIComponent(i.id)
                }
              >
                {i.label}
              </Link>
              <small>{i.status}</small>
            </div>
          ))
        ) : (
          <Empty title={q ? "No matches" : "No saved " + kind}>
            <Star size={13} /> Star a stock or route to follow it here.
          </Empty>
        )}
      </section>
    </>
  );
}
type Holding = {
  asset: string;
  token: Token;
  quantity: string;
  value: string | null;
  high: Leg | null;
};
export function Portfolio() {
  const w = useWallet(),
    qc = useQueryClient(),
    r = useRead<{ items: Holding[] }>(
      "portfolio?address=" + w.address,
      !!w.address,
    );
  const rows = r.data?.items || [],
    valued = rows.filter((i) => i.value !== null);
  return (
    <>
      <Heading title="Portfolio">
        Public Solana holdings matched to the exact token mint.
      </Heading>
      {!w.address ? (
        <section className="panel">
          <Empty title="View your tokenized-stock holdings">
            Connect a wallet or enter a public address to compare the highest
            observed price for each held token.
          </Empty>
          <div className="centerAction">
            <button className="btn primary" onClick={w.show}>
              <Wallet size={15} />
              Connect wallet
            </button>
          </div>
        </section>
      ) : (
        <section className="panel">
          <div className="panelTitle">
            <div>
              <small>
                {r.data?.coverage === "pending"
                  ? pendingCoverage
                  : "Valued holdings · " +
                    valued.length +
                    "/" +
                    rows.length +
                    " priced"}
              </small>
              <h2>
                {valued.length
                  ? money(
                      valued
                        .reduce((s, i) => s.plus(i.value!), new Decimal(0))
                        .toString(),
                    )
                  : "—"}
              </h2>
              <code>{w.address}</code>
            </div>
            <button
              className="btn"
              onClick={() => {
                w.disconnect();
                qc.removeQueries({
                  predicate: (x) =>
                    String(x.queryKey[1]).startsWith("portfolio?"),
                });
              }}
            >
              Disconnect
            </button>
          </div>
          <div className="tableScroll">
            <table>
              <thead>
                <tr>
                  {[
                    "Token / issuer",
                    "Quantity",
                    "Indicative value",
                    "Highest price",
                    "Highest price on",
                    "Last trade",
                    "Market",
                  ].map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.token.mint}>
                    <td>
                      <Link href={"/assets/" + i.asset}>{i.token.symbol}</Link>
                      <small>{i.token.issuerName}</small>
                    </td>
                    <td>{i.quantity}</td>
                    <td>{money(i.value)}</td>
                    <td>{money(i.high?.price)}</td>
                    <td>
                      {i.high?.name || "Unpriced"} {i.high?.kind}
                    </td>
                    <td>{i.high ? stamp(i.high.at) : "—"}</td>
                    <td>
                      <OutLink url={i.high?.url || null}>View</OutLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!rows.length && (
            <Empty
              title={
                r.isLoading
                  ? "Reading public balances"
                  : r.isError
                    ? "Wallet data unavailable"
                    : r.data?.coverage === "pending"
                      ? pendingCoverage
                      : "No recognized stock tokens"
              }
            >
              {r.isError
                ? "The public RPC or market snapshot is unavailable."
                : r.data?.coverage === "pending"
                  ? "Portfolio recognition resumes when verified market coverage is available."
                  : "Balances include SPL Token and Token-2022 accounts."}
            </Empty>
          )}
        </section>
      )}
      <p className="notice">
        Highest observed prices are indicative. CEX deposit and withdrawal
        availability is unknown.
      </p>
    </>
  );
}
