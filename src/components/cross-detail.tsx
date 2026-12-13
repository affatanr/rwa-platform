"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Info } from "lucide-react";
import type {
  IssuerDetail,
  IssuerHistory,
  IssuerMarket,
  IssuerComparison,
} from "@/lib/cross-types";
import type { Token } from "@/lib/model";
import { issuerNames } from "./priority";
import { money, pct } from "@/lib/money";
import { lowVolume, volumeWarning } from "@/lib/quality";
import { Chart } from "./charts";
import { Empty, OutLink, StarButton } from "./ui";
import { stamp, useRead } from "./state";
import "./cross-detail.css";

const colors = ["#7376ed", "#099b8b", "#ce4e8a", "#ea701c", "#3282c9"];
// Assign by issuer identity, never by price rank or the selected quote.
function issuerColors(tokens: Token[]) {
  return new Map(
    [
      ...new Set([...Object.keys(issuerNames), ...tokens.map((t) => t.issuer)]),
    ].map((id, i) => [id, colors[i % colors.length]]),
  );
}
const quotes = { "usd-coin": "USDC", tether: "USDT" };
const value = (x: string | number) =>
  Number(x).toLocaleString("en-US", { maximumSignificantDigits: 9 });
const clock = (time: number) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(time)) + " UTC";
const elapsed = (ms: number) =>
  ms < 60000 ? Math.floor(ms / 1000) + "s" : Math.floor(ms / 60000) + "m";

function History({
  path,
  tokens,
  quote,
}: {
  path: string;
  tokens: Token[];
  quote: keyof typeof quotes;
}) {
  const [range, setRange] = useState("24h");
  const r = useRead<IssuerHistory>(
    path + "/history?quote=" + quote + "&range=" + range,
  );
  const rows = r.data?.points ?? [];
  const palette = issuerColors(tokens);
  const series = tokens
    .map((t) => ({
      label: t.issuerName + " · " + t.symbol,
      color: palette.get(t.issuer)!,
      values: rows.map((p) =>
        p.prices[t.id] ? Number(p.prices[t.id].value) : null,
      ),
    }))
    .filter((s) => s.values.some((v) => v != null));
  const points = rows.map(({ time, discrepancy }, i) => ({
    time,
    low: series.find((s) => s.values[i] != null)?.values[i] ?? null,
    high: null,
    spread: discrepancy ? Number(discrepancy.spread) : null,
  }));
  const captions = rows.map((p) =>
    tokens
      .flatMap((t) => {
        const price = p.prices[t.id];
        return price
          ? [
              t.issuerName +
                " " +
                t.symbol +
                " · " +
                price.venue +
                " · " +
                value(price.value) +
                " " +
                quotes[quote] +
                " at " +
                clock(price.at),
            ]
          : [];
      })
      .join(" / "),
  );
  const spreads = rows.map((p) => p.discrepancy);
  const last = spreads.findLast((d) => d !== null);
  const caption = (d: NonNullable<typeof last>) =>
    clock(d.at) +
    " · " +
    d.low +
    " / " +
    d.high +
    " · " +
    pct(d.spread) +
    (d.durationMs ? " · observed span " + elapsed(d.durationMs) : "");
  return (
    <section className="panel padded crossHistory">
      <div className="panelTitle">
        <h2>Issuer history · {quotes[quote]}</h2>
        <div className="inline">
          {["1h", "24h", "7d"].map((v) => (
            <button
              className="btn"
              key={v}
              aria-pressed={range === v}
              onClick={() => setRange(v)}
            >
              {v}
            </button>
          ))}
        </div>
      </div>
      {series.length ? (
        <>
          <p className="subtitle">
            Last reported trade per token in each{" "}
            {r.data?.resolution === 3600
              ? "hourly"
              : r.data?.resolution === 300
                ? "5-minute"
                : "30-second"}{" "}
            interval. Missing observations stay blank.
          </p>
          <Chart
            points={points}
            observations={{ series, captions }}
            sync={path}
          />
          <h2>Observed discrepancy</h2>
          {last ? (
            <>
              <p className="subtitle">Latest sample · {caption(last)}</p>
              <Chart
                points={points}
                spread
                observations={{
                  series: [
                    {
                      label: "Raw discrepancy",
                      color: "#ea701c",
                      values: points.map((p) => p.spread),
                    },
                  ],
                  captions: spreads.map((d) => (d ? caption(d) : "")),
                }}
                sync={path}
              />
              <small>
                Maximum percentage difference across market closes within five
                minutes of each other. The observed span covers consecutive
                samples of the same two markets. Gaps and hourly data cannot
                establish duration.
              </small>
            </>
          ) : (
            <p className="subtitle">
              No cross-issuer trades aligned within five minutes in these
              intervals.
            </p>
          )}
        </>
      ) : (
        <p className="subtitle" role="status">
          {r.isLoading
            ? "Loading history…"
            : r.isError
              ? "History unavailable."
              : "No stored trades in this interval."}
        </p>
      )}
    </section>
  );
}

function Products({
  tokens,
  markets,
  unit,
  comparison,
}: {
  tokens: Token[];
  markets: IssuerMarket[];
  unit: string;
  comparison?: IssuerComparison;
}) {
  const palette = issuerColors(tokens);
  const fresh = markets.filter((m) => m.status === "Current");
  const prices = fresh.map((m) => Number(m.nativePrice));
  const min = prices.length ? Math.min(...prices) : 0;
  const max = prices.length ? Math.max(...prices) : 0;
  const position = (price: number) =>
    max === min ? 50 : (100 * (price - min)) / (max - min);
  const issuers = [...new Set(tokens.map((t) => t.issuer))]
    .map((id) => {
      const products = tokens.filter((t) => t.issuer === id);
      const legs = fresh.filter((m) => m.issuer === id);
      const high = Math.max(...legs.map((m) => +m.nativePrice));
      const selected =
        comparison?.high.issuer === id
          ? comparison.high
          : comparison?.low.issuer === id
            ? comparison.low
            : undefined;
      return {
        id,
        products,
        legs,
        low: Math.min(...legs.map((m) => +m.nativePrice)),
        high,
        selected,
        // The selected low can belong to the issuer with the widest range.
        sortPrice: selected ? +selected.nativePrice : high,
      };
    })
    .sort((a, b) => b.sortPrice - a.sortPrice || a.id.localeCompare(b.id));
  return (
    <div className="crossProducts">
      {issuers.map(({ id, products, legs, low, high, selected }) => (
        <div key={id} className="crossProduct" data-issuer={id}>
          <div className="crossIssuerLabel">
            <b>
              <i
                className="issuerDot"
                style={{ background: palette.get(id) }}
              />
              {products[0].issuerName}
            </b>
            <small>
              {products.map((t, i) => (
                <span key={t.id}>
                  {i > 0 && " / "}
                  <a
                    className="external"
                    href={"https://explorer.solana.com/address/" + t.mint}
                    target="_blank"
                    rel="noreferrer"
                    title={t.mint}
                    aria-label={t.symbol + " Solana mint for " + t.issuerName}
                  >
                    {t.symbol}
                  </a>
                </span>
              ))}{" "}
              · {legs.length} fresh {legs.length === 1 ? "market" : "markets"}
            </small>
          </div>
          {legs.length > 0 && (
            <div className="crossTrack" style={{ color: palette.get(id) }}>
              {low !== high && (
                <span
                  className="crossSegment"
                  style={{
                    left: position(low) + "%",
                    width: position(high) - position(low) + "%",
                  }}
                />
              )}
              {selected ? (
                <span
                  className="crossMarker crossSelectedPrice"
                  style={{ left: position(+selected.nativePrice) + "%" }}
                  title={value(selected.nativePrice) + " " + unit}
                >
                  <span>{selected === comparison?.high ? "High" : "Low"}</span>
                </span>
              ) : low === high ? (
                <span
                  className="crossMarker"
                  style={{ left: position(low) + "%" }}
                />
              ) : null}
            </div>
          )}
          <span className="crossRangeValue">
            {legs.length ? (
              <>
                {value(low)}
                {low !== high && " – " + value(high)} {unit}
              </>
            ) : (
              <span className="muted">No fresh {unit} market</span>
            )}
          </span>
        </div>
      ))}
      {prices.length > 0 && (
        <div
          className="crossPriceScale"
          aria-label={"Shared price scale in " + unit}
        >
          <div>
            {min === max ? (
              <span>{value(min)}</span>
            ) : (
              <>
                <span>{value(min)}</span>
                <span>{value(max)}</span>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type MarketSort =
  | "issuer"
  | "venue"
  | "price"
  | "volume"
  | "depth"
  | "liquidity"
  | "at"
  | "status";
function ObservedMarkets({
  markets,
  tokens,
  unit,
  comparison,
}: {
  markets: IssuerMarket[];
  tokens: Token[];
  unit: string;
  comparison?: IssuerComparison;
}) {
  const [issuer, setIssuer] = useState("");
  const [venue, setVenue] = useState("");
  const [sort, setSort] = useState<MarketSort>("price");
  const [ascending, setAscending] = useState(false);
  const palette = issuerColors(tokens);
  const fresh = markets.filter((m) => m.status === "Current");
  const low = Math.min(...fresh.map((m) => +m.nativePrice)),
    high = Math.max(...fresh.map((m) => +m.nativePrice));
  const sortable = (
    m: IssuerMarket,
    key: MarketSort,
  ): string | number | null => {
    switch (key) {
      case "issuer":
        return m.issuerName;
      case "venue":
        return m.name;
      case "price":
        return +m.nativePrice;
      case "volume":
        return m.volume === null ? null : +m.volume;
      case "depth":
        return m.kind === "DEX" || m.up === null || m.down === null
          ? null
          : Math.min(+m.up, +m.down);
      case "liquidity":
        return m.liquidity == null ? null : +m.liquidity;
      case "at":
        return Date.parse(m.at);
      case "status":
        return m.status;
    }
  };
  const rows = markets
    .filter(
      (m) => (!issuer || m.issuer === issuer) && (!venue || m.venue === venue),
    )
    .sort((a, b) => {
      const x = sortable(a, sort),
        y = sortable(b, sort);
      if (x === null || y === null)
        return x === y ? a.id.localeCompare(b.id) : x === null ? 1 : -1;
      const order =
        typeof x === "number" && typeof y === "number"
          ? x - y
          : String(x).localeCompare(String(y));
      return (ascending ? order : -order) || a.id.localeCompare(b.id);
    });
  const columns: [MarketSort, string][] = [
    ["issuer", "Issuer / token"],
    ["venue", "Exchange"],
    ["price", "Reported price"],
    ["volume", "24h volume"],
    ["depth", "2% depth ↑ / ↓"],
    ["liquidity", "Pool liquidity"],
    ["at", "Last trade"],
    ["status", "Status"],
  ];
  return (
    <section className="panel crossObserved">
      <div className="panelTitle">
        <h2>Observed markets</h2>
        <small>
          {fresh.length} fresh · {markets.length} total {unit} markets
        </small>
      </div>
      <div className="crossMarketFilters">
        <label>
          Issuer{" "}
          <select value={issuer} onChange={(e) => setIssuer(e.target.value)}>
            <option value="">All issuers</option>
            {[
              ...new Map(tokens.map((t) => [t.issuer, t.issuerName])).entries(),
            ].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Venue{" "}
          <select value={venue} onChange={(e) => setVenue(e.target.value)}>
            <option value="">All venues</option>
            {[...new Map(markets.map((m) => [m.venue, m.name])).entries()]
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className="tableScroll">
        <table>
          <thead>
            <tr>
              {columns.map(([key, label]) => (
                <th
                  key={key}
                  aria-sort={
                    sort === key
                      ? ascending
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    className="crossSort"
                    onClick={() => {
                      setSort(key);
                      setAscending(sort === key ? !ascending : false);
                    }}
                  >
                    {label}
                    {sort === key ? (ascending ? " ↑" : " ↓") : ""}
                  </button>
                  {key === "depth" && (
                    <span
                      className="crossDepthHelp"
                      tabIndex={0}
                      role="img"
                      aria-label="2% depth: reported order-book buy and sell depth in USD within 2% of the market price. Pool liquidity is separate. Sort uses the smaller available side."
                      title="Reported order-book depth in USD within 2% of price, upward / downward. Sort uses the smaller side. DEX pool liquidity is separate."
                    >
                      <Info size={12} />
                      <span role="tooltip">
                        Reported order-book depth in USD within 2% of price,
                        upward / downward. Sort uses the smaller side. DEX pool
                        liquidity is separate.
                      </span>
                    </span>
                  )}
                </th>
              ))}
              <th>Market link</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const eligible = m.status === "Current";
              return (
                <tr
                  key={m.id}
                  data-status={m.status}
                  className={eligible ? "" : "crossInactiveMarket"}
                >
                  <td>
                    <b>
                      <i
                        className="issuerDot"
                        style={{ background: palette.get(m.issuer) }}
                      />
                      {m.issuerName}
                    </b>
                    <small>
                      {m.symbol}/{m.quote}
                    </small>
                  </td>
                  <td>
                    <div className="crossVenue">
                      {m.logo && (
                        <img
                          src={m.logo}
                          alt=""
                          width={16}
                          height={16}
                          referrerPolicy="no-referrer"
                        />
                      )}
                      <span>
                        {m.name}
                        <small>{m.kind}</small>
                      </span>
                    </div>
                  </td>
                  <td className="numeric" title={m.nativePrice}>
                    {value(m.nativePrice)} {m.quote}
                    {eligible && +m.nativePrice === high && (
                      <small className="crossExtremum">Highest eligible</small>
                    )}
                    {eligible && +m.nativePrice === low && (
                      <small className="crossExtremum">Lowest eligible</small>
                    )}
                    {(m.id === comparison?.low.id ||
                      m.id === comparison?.high.id) && (
                      <small>
                        Selected {m.id === comparison?.low.id ? "low" : "high"}
                      </small>
                    )}
                  </td>
                  <td className="numeric">
                    {money(m.volume, true)}
                    {lowVolume(m.volume) && (
                      <small className="crossWarning" title={volumeWarning}>
                        Low volume
                      </small>
                    )}
                  </td>
                  <td className="numeric">
                    {m.kind === "DEX"
                      ? "—"
                      : money(m.up, true) + " / " + money(m.down, true)}
                  </td>
                  <td className="numeric">{money(m.liquidity, true)}</td>
                  <td>
                    <time dateTime={m.at} title={m.at}>
                      {stamp(m.at)}
                    </time>
                  </td>
                  <td>
                    <span className={eligible ? "" : "crossWarning"}>
                      {m.status}
                    </span>
                    <small>Identity verified</small>
                  </td>
                  <td>
                    <OutLink url={m.url}>Open market</OutLink>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="padded" role="status">
          {issuer || venue
            ? `No verified ${unit} markets match these filters.`
            : `No verified ${unit} markets.`}
        </p>
      )}
      <p className="crossMarketNote">
        Indicative reported prices · {unit}. Stale and flagged markets remain
        labeled and are excluded from fresh ranges and extrema.
      </p>
    </section>
  );
}

export function CrossDetail({
  id,
  initialQuote,
}: {
  id: string;
  initialQuote: "" | "usd-coin" | "tether";
}) {
  const path = "cross-issuer/" + encodeURIComponent(id);
  const r = useRead<IssuerDetail>(path);
  const [selected, setSelected] = useState(initialQuote);
  const data = r.data;
  const back = (
    <Link className="back" href="/?mode=issuer">
      <ArrowLeft size={14} /> Cross-Issuer scanner
    </Link>
  );
  if (!data || r.isError)
    return (
      <>
        {back}
        <Empty
          title={
            r.isLoading ? "Loading issuer products…" : "Comparison unavailable"
          }
        >
          {r.error?.message ?? "Checking eligible markets."}
        </Empty>
      </>
    );
  const quote =
    selected ||
    data.comparisons[0]?.low.quoteId ||
    data.markets[0]?.quoteId ||
    "usd-coin";
  const unit = quotes[quote],
    markets = data.markets.filter((m) => m.quoteId === quote);
  const comparison = data.comparisons.find((c) => c.low.quoteId === quote);
  const fresh = markets.filter((m) => m.status === "Current");
  const activeIssuers = new Set(fresh.map((m) => m.issuer)).size;
  const registeredIssuers = new Set(data.tokens.map((t) => t.issuer)).size;
  return (
    <div className="crossDetail">
      {back}
      <div className="titleRow">
        <div>
          <h1>
            {data.name} <small>{data.symbol}</small>
          </h1>
          <p className="subtitle">
            {data.listing?.security} · {data.listing?.exchange}
            {data.partial ? " · Partial coverage" : ""}
          </p>
        </div>
        <StarButton kind="stocks" id={id} />
      </div>
      <section className="panel">
        <div className="tabs" aria-label="Quote asset">
          {(["usd-coin", "tether"] as const).map((q) => (
            <button
              key={q}
              aria-pressed={quote === q}
              className={quote === q ? "active" : ""}
              onClick={() => setSelected(q)}
            >
              {quotes[q]}
            </button>
          ))}
        </div>
        <div className="padded">
          <div className="panelTitle">
            <h2>Issuer price ranges</h2>
            <small>
              {activeIssuers}/{registeredIssuers} active / registered issuers ·{" "}
              {fresh.length} fresh {unit} markets
            </small>
          </div>
          <Products
            tokens={data.tokens}
            markets={markets}
            unit={unit}
            comparison={comparison}
          />
          {comparison ? (
            <div
              className="crossResult"
              aria-label="Selected cross-issuer comparison"
            >
              <div>
                <small>Selected low</small>
                <b>
                  {value(comparison.low.nativePrice)} {unit}
                </b>
                <span>
                  {comparison.low.issuerName} · {comparison.low.name}
                </span>
              </div>
              <div>
                <small>Selected high</small>
                <b>
                  {value(comparison.high.nativePrice)} {unit}
                </b>
                <span>
                  {comparison.high.issuerName} · {comparison.high.name}
                </span>
              </div>
              <div>
                <small>Discrepancy</small>
                <b>{pct(comparison.spread)}</b>
                <span>
                  Unnormalized · {value(comparison.difference)} {unit}{" "}
                  difference
                </span>
              </div>
            </div>
          ) : (
            <p className="subtitle">
              No fresh, aligned cross-issuer comparison in {unit}.
            </p>
          )}
        </div>
      </section>
      <ObservedMarkets
        key={quote}
        markets={markets}
        tokens={data.tokens}
        unit={unit}
        comparison={comparison}
      />
      <History path={path} tokens={data.tokens} quote={quote} />
    </div>
  );
}
