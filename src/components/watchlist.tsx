"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Search, Star, Wallet } from "lucide-react";
import type { Leg } from "@/lib/model";
import { money, pct } from "@/lib/money";
import { AssetName, Empty, MarketAttribution, StarButton } from "./ui";
import { stamp, useLocal, useRead, pendingCoverage } from "./state";
import { useWallet } from "./wallet";
import "./watchlist.css";

type Kind = "stocks" | "routes";
type WatchItem = {
  id: string;
  asset: string;
  symbol: string;
  name: string;
  image: string | null;
  status: "Current" | "Stale" | "Inactive" | "Unavailable";
  at: string | null;
  low: Leg | null;
  high: Leg | null;
  spread: string | null;
  trend: (number | null)[];
};

// The API returns 30 fixed two-minute buckets; null buckets stay disconnected.
function Trend({
  values,
  spread,
  unit,
}: {
  values: WatchItem["trend"];
  spread: boolean;
  unit?: string;
}) {
  const valid = values.filter(
    (n): n is number => n !== null && Number.isFinite(n),
  );
  if (!valid.length)
    return <span className="watchMissing">No observations</span>;
  const min = Math.min(...valid),
    max = Math.max(...valid);
  const y = (value: number) =>
    max === min ? 18 : 31 - ((value - min) / (max - min)) * 26;
  const x = (index: number) =>
    3 + (index / Math.max(values.length - 1, 1)) * 106;
  const segments: { x: number; y: number }[][] = [];
  let segment: { x: number; y: number }[] = [];
  values.forEach((value, index) => {
    if (value !== null && Number.isFinite(value))
      segment.push({ x: x(index), y: y(value) });
    else if (segment.length) {
      segments.push(segment);
      segment = [];
    }
  });
  if (segment.length) segments.push(segment);
  const format = (value: number) =>
    spread
      ? pct(value)
      : value.toLocaleString("en-US", { maximumFractionDigits: 6 }) +
        " " +
        (unit || "USD");
  const label = `One-hour ${spread ? "gross spread" : "price"} observations: ${format(valid[0])} to ${format(valid.at(-1)!)}. Gaps indicate missing observations.`;
  return (
    <svg
      className="watchTrend"
      viewBox="0 0 112 36"
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      {segments.map((points, index) =>
        points.length === 1 ? (
          <circle
            key={index}
            cx={points[0].x}
            cy={points[0].y}
            r="1.8"
            fill="currentColor"
          />
        ) : (
          <polyline
            key={index}
            points={points.map((point) => `${point.x},${point.y}`).join(" ")}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ),
      )}
    </svg>
  );
}

function Market({ leg }: { leg: Leg }) {
  const [failed, setFailed] = useState(false);
  const native =
    leg.nativePrice != null && Number.isFinite(Number(leg.nativePrice));
  return (
    <div className="watchMarket">
      {leg.logo && !failed ? (
        <img
          src={leg.logo}
          alt=""
          width="18"
          height="18"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="watchVenueFallback" aria-hidden="true">
          {leg.name.slice(0, 1)}
        </span>
      )}
      <span className="watchMarketIdentity">
        <b>{leg.name}</b>
        <small>
          {leg.symbol}/{leg.quote} · {leg.kind}
        </small>
      </span>
      <span className="watchPrice">
        {native
          ? Number(leg.nativePrice).toLocaleString("en-US", {
              maximumFractionDigits: 6,
            })
          : money(leg.price)}
        <small>{native ? leg.quote : "USD"}</small>
      </span>
    </div>
  );
}

export function Watchlist() {
  const wallet = useWallet();
  return (
    <div className="watchlist">
      <div className="titleRow">
        <div>
          <h1>Watchlist</h1>
        </div>
      </div>
      {wallet.address ? (
        <Monitoring />
      ) : (
        <section className="panel watchGate">
          <span className="watchGateIcon">
            <Wallet size={26} aria-hidden="true" />
          </span>
          <h2>Follow your saved stocks and routes</h2>
          <p>
            Connect a Solana wallet to access your watchlist. Your saved items
            stay in this browser.
          </p>
          <button className="btn primary" onClick={wallet.show}>
            <Wallet size={16} aria-hidden="true" />
            Connect Wallet
          </button>
        </section>
      )}
    </div>
  );
}

function Monitoring() {
  const [stocks] = useLocal<string[]>("stocks", []);
  const [routes] = useLocal<string[]>("routes", []);
  const [kind, setKind] = useState<Kind>("stocks");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState("saved");
  const ids = [
    ...new Set(
      (kind === "stocks" ? stocks : routes).filter(
        (id) => typeof id === "string",
      ),
    ),
  ];
  const result = useRead<{ items: WatchItem[] }>(
    "watchlist?" + new URLSearchParams({ kind, ids: ids.join(",") }),
    ids.length > 0,
  );
  const rows = ids
    .map(
      (id): WatchItem =>
        (!result.isError &&
          result.data?.items.find((item) => item.id === id)) || {
          id,
          asset: kind === "stocks" ? id : "",
          symbol: "",
          name: id,
          image: null,
          status: "Unavailable",
          at: null,
          low: null,
          high: null,
          spread: null,
          trend: [],
        },
    )
    .filter(
      (item) =>
        (!status || item.status === status) &&
        [item.symbol, item.name, item.id, item.low?.name, item.high?.name].some(
          (value) => value?.toLowerCase().includes(search.trim().toLowerCase()),
        ),
    );
  if (sort === "name")
    rows.sort((a, b) => (a.symbol || a.name).localeCompare(b.symbol || b.name));
  if (sort === "status")
    rows.sort(
      (a, b) =>
        ["Current", "Stale", "Inactive", "Unavailable"].indexOf(a.status) -
        ["Current", "Stale", "Inactive", "Unavailable"].indexOf(b.status),
    );
  return (
    <section className="panel watchPanel">
      <div className="tabs" aria-label="Saved item type">
        {(["stocks", "routes"] as const).map((tab) => (
          <button
            key={tab}
            className={kind === tab ? "active" : ""}
            aria-pressed={kind === tab}
            onClick={() => setKind(tab)}
          >
            {tab === "stocks" ? "Stocks" : "Routes"}
            <span className="watchTabCount">
              {tab === "stocks" ? stocks.length : routes.length}
            </span>
          </button>
        ))}
      </div>
      <div className="toolbar watchToolbar">
        <label className="search">
          <Search size={16} aria-hidden="true" />
          <input
            aria-label="Search watchlist"
            placeholder="Search stocks, routes or exchanges…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className="watchFilter">
          <span>Status</span>
          <select
            aria-label="Filter watchlist status"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">All statuses</option>
            {["Current", "Stale", "Inactive", "Unavailable"].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label className="watchFilter">
          <span>Sort</span>
          <select
            aria-label="Sort watchlist"
            value={sort}
            onChange={(event) => setSort(event.target.value)}
          >
            <option value="saved">Saved order</option>
            <option value="name">Stock name</option>
            <option value="status">Status</option>
          </select>
        </label>
      </div>
      {result.data?.coverage === "pending" && (
        <div className="watchError" role="status">
          {pendingCoverage}
        </div>
      )}
      {result.isError && (
        <div className="watchError" role="alert">
          <span>{result.error.message}</span>
          <button className="btn" onClick={() => void result.refetch()}>
            Try again
          </button>
        </div>
      )}
      {rows.length > 0 && <MarketAttribution />}
      {rows.length ? (
        <div
          className="tableScroll watchTableScroll"
          role="region"
          aria-label={`${kind === "stocks" ? "Saved stocks" : "Saved routes"} monitoring table`}
          tabIndex={0}
        >
          <table className="watchTable">
            <caption className="sr-only">
              Saved {kind}. Prices are indicative last trades. One-hour charts
              preserve missing observations.
            </caption>
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Saved</span>
                  <Star size={13} aria-hidden="true" />
                </th>
                <th scope="col">Stock</th>
                <th scope="col">
                  {kind === "stocks"
                    ? "Observed market / Price"
                    : "Pair / Route"}
                </th>
                {kind === "routes" && (
                  <th scope="col" className="watchNumeric">
                    Gross spread
                  </th>
                )}
                <th scope="col">
                  {kind === "routes" ? "Spread" : "Price"} · 1H
                </th>
                <th scope="col">Updated / Status</th>
                <th scope="col">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => {
                const pending = result.isLoading && !result.data;
                const href = `/${kind === "stocks" ? "assets" : "opportunities"}/${encodeURIComponent(item.id)}`;
                return (
                  <tr
                    key={item.id}
                    className={
                      item.status !== "Current" ? "watchNotCurrent" : ""
                    }
                  >
                    <td>
                      <StarButton id={item.id} kind={kind} />
                    </td>
                    <td>
                      {item.asset ? (
                        <AssetName
                          id={item.asset}
                          symbol={item.symbol || item.id}
                          name={item.name}
                          image={item.image}
                        />
                      ) : (
                        <Link
                          className="watchUnknown"
                          href={href}
                          title={item.name}
                        >
                          {item.name}
                        </Link>
                      )}
                    </td>
                    <td className="watchMarkets">
                      {item.low ? (
                        <>
                          <Market key={item.low.id} leg={item.low} />
                          {item.high && (
                            <Market key={item.high.id} leg={item.high} />
                          )}
                        </>
                      ) : (
                        <span
                          className={pending ? "watchLoading" : "watchMissing"}
                        >
                          {pending
                            ? "Loading observations…"
                            : "No available market"}
                        </span>
                      )}
                    </td>
                    {kind === "routes" && (
                      <td className="watchNumeric">
                        <strong>{pct(item.spread)}</strong>
                      </td>
                    )}
                    <td>
                      <Trend
                        values={item.trend}
                        spread={kind === "routes"}
                        unit={
                          item.low?.nativePrice != null ? item.low.quote : "USD"
                        }
                      />
                    </td>
                    <td>
                      <div className="watchFreshness">
                        <span
                          className={`watchStatus watchStatus${item.status}`}
                        >
                          {pending ? "Loading…" : item.status}
                        </span>
                        {item.at ? (
                          <time dateTime={item.at}>{stamp(item.at)}</time>
                        ) : (
                          <small>No source time</small>
                        )}
                      </div>
                    </td>
                    <td>
                      <Link
                        className="icon watchDetails"
                        href={href}
                        aria-label={`View ${item.symbol || item.name} ${kind === "stocks" ? "stock" : "route"} details`}
                      >
                        <ArrowUpRight size={17} aria-hidden="true" />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title={
            search || status ? "No matching saved items" : `No saved ${kind}`
          }
        >
          {search || status ? (
            <button
              className="btn"
              onClick={() => {
                setSearch("");
                setStatus("");
              }}
            >
              Clear filters
            </button>
          ) : (
            <>
              <span>
                Star a {kind === "stocks" ? "stock" : "route"} to follow it
                here.
              </span>
              <Link className="btn" href={kind === "stocks" ? "/assets" : "/"}>
                Explore {kind === "stocks" ? "stocks" : "routes"}
                <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            </>
          )}
        </Empty>
      )}
      {rows.length > 0 && (
        <div className="watchFooter">
          <span>
            {rows.length} saved {kind === "stocks" ? "stock" : "route"}
            {rows.length === 1 ? "" : "s"}
          </span>
          <span>
            Indicative last trades{kind === "routes" ? " · Gross spread" : ""}
          </span>
        </div>
      )}
    </section>
  );
}
