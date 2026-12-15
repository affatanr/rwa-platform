"use client";
import { useState } from "react";
import Decimal from "decimal.js";
import { Wallet, PieChart, ArrowRight } from "lucide-react";
import type { Leg, Token } from "@/lib/model";
import { money } from "@/lib/money";
import { stamp, pendingCoverage, useRead } from "./state";
import { AssetName, Empty, MarketAttribution, OutLink } from "./ui";
import { useWallet } from "./wallet";
import styles from "./portfolio.module.css";
type Holding = {
  asset: string;
  assetName?: string;
  assetSymbol?: string;
  assetImage?: string | null;
  token: Token;
  quantity: string;
  value: string | null;
  high: Leg | null;
};
type Allocation = {
  id: string;
  symbol: string;
  name: string;
  value: Decimal;
  share: number;
  color: string;
  offset: number;
};
const colors = [
  "#f97316",
  "#6366f1",
  "#0d9488",
  "#c026d3",
  "#0284c7",
  "#ca8a04",
  "#64748b",
];
function MarketLogo({ market }: { market: Leg }) {
  const [failed, setFailed] = useState<string | null>(null);
  return market.logo && failed !== market.logo ? (
    <img
      src={market.logo}
      alt=""
      width={20}
      height={20}
      referrerPolicy="no-referrer"
      onError={() => setFailed(market.logo)}
    />
  ) : (
    <span className={styles.venueInitial}>{market.name.slice(0, 1)}</span>
  );
}
function AllocationChart({
  items,
  total,
}: {
  items: Allocation[];
  total: Decimal;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const current = items.find((i) => i.id === selected);
  return (
    <section
      className={"panel " + styles.allocation}
      aria-labelledby="allocation-title"
    >
      <h2 id="allocation-title">Asset allocation</h2>
      <div className={styles.allocationBody}>
        <div className={styles.donut}>
          <svg
            viewBox="0 0 200 200"
            aria-label="Allocation by available market value"
            role="group"
          >
            <circle
              cx="100"
              cy="100"
              r="76"
              fill="none"
              stroke="var(--line)"
              strokeWidth="22"
            />
            {items.map((i) => (
              <circle
                key={i.id}
                className={styles.segment}
                cx="100"
                cy="100"
                r="76"
                fill="none"
                stroke={i.color}
                strokeWidth={current?.id === i.id ? "28" : "22"}
                pathLength="100"
                strokeDasharray={`${i.share} ${100 - i.share}`}
                strokeDashoffset={-i.offset}
                transform="rotate(-90 100 100)"
                opacity={!current || current.id === i.id ? 1 : 0.3}
                role="button"
                tabIndex={0}
                aria-label={`${i.symbol}: ${i.share.toFixed(1)}%, ${money(i.value.toString())}`}
                aria-pressed={current?.id === i.id}
                onClick={() => setSelected(current?.id === i.id ? null : i.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelected(current?.id === i.id ? null : i.id);
                  }
                }}
              >
                <title>
                  {i.name}: {i.share.toFixed(1)}%
                </title>
              </circle>
            ))}
          </svg>
          <div className={styles.donutCenter} aria-live="polite">
            <span>{current ? current.symbol : "Market value"}</span>
            <strong>{money((current?.value || total).toString())}</strong>
            {current && <small>{current.share.toFixed(1)}%</small>}
          </div>
        </div>
        <div className={styles.legend} aria-label="Asset allocation selection">
          {items.map((i) => (
            <button
              key={i.id}
              aria-pressed={current?.id === i.id}
              onClick={() => setSelected(current?.id === i.id ? null : i.id)}
            >
              <i style={{ background: i.color }} />
              <span>{i.symbol}</span>
              <strong>{i.share.toFixed(1)}%</strong>
            </button>
          ))}
        </div>
      </div>
      <small className={styles.allocationBasis}>
        Available values only · unpriced holdings excluded
      </small>
    </section>
  );
}
export function Portfolio() {
  const wallet = useWallet();
  // Re-key the entire balance view so account switches clear selection and old rows immediately.
  return (
    <div className={styles.page}>
      <div className="titleRow">
        <h1>Portfolio</h1>
      </div>
      {!wallet.address ? (
        <section className={"panel " + styles.connectPanel}>
          <div className={styles.connectMark}>
            <Wallet size={28} />
          </div>
          <h2>Your tokenized-stock holdings</h2>
          <p>
            Connect a Solana wallet to view your holdings and asset allocation.
          </p>
          <button className="btn primary" onClick={wallet.show}>
            <Wallet size={16} />
            Connect wallet
            <ArrowRight size={16} />
          </button>
        </section>
      ) : (
        <Holdings key={wallet.address} address={wallet.address} />
      )}
    </div>
  );
}
function Holdings({ address }: { address: string }) {
  const r = useRead<{ items: Holding[] }>("portfolio?address=" + address);
  const rows = r.data?.items || [];
  const valued = rows.filter((i) => i.value !== null);
  const total = valued.reduce((sum, i) => sum.plus(i.value!), new Decimal(0));
  const grouped = new Map<
    string,
    { symbol: string; name: string; value: Decimal }
  >();
  for (const i of valued) {
    const value = new Decimal(i.value!);
    if (!value.isFinite() || !value.gt(0)) continue;
    const previous = grouped.get(i.asset);
    grouped.set(i.asset, {
      symbol: i.assetSymbol || i.token.symbol,
      name: i.assetName || i.token.symbol,
      value: (previous?.value || new Decimal(0)).plus(value),
    });
  }
  const sorted = [...grouped].sort((a, b) => b[1].value.cmp(a[1].value));
  const allocations: Allocation[] = [];
  let offset = 0;
  for (const [id, item] of sorted) {
    const share = item.value.div(total).times(100).toNumber();
    allocations.push({
      ...item,
      id,
      share,
      color: colors[allocations.length % colors.length],
      offset,
    });
    offset += share;
  }
  if (!rows.length)
    return (
      <section className="panel" aria-busy={r.isLoading}>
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
            ? "Public balances could not be loaded. Try again shortly."
            : r.isLoading
              ? "Looking for supported tokenized stocks in your wallet."
              : r.data?.coverage === "pending"
                ? "Holdings will appear when verified market coverage is available."
                : "No supported tokenized stocks were found in your SPL Token or Token-2022 accounts."}
        </Empty>
        {r.isError && (
          <div className="centerAction">
            <button className="btn" onClick={() => void r.refetch()}>
              Try again
            </button>
          </div>
        )}
      </section>
    );
  return (
    <>
      {r.isError && (
        <p role="alert" className={styles.error}>
          Balances could not be refreshed. Showing the last available holdings.{" "}
          <button className="btn" onClick={() => void r.refetch()}>
            Try again
          </button>
        </p>
      )}
      <div className={styles.overview}>
        <section
          className={"panel " + styles.summary}
          aria-labelledby="portfolio-value"
        >
          <div>
            <span id="portfolio-value" className={styles.summaryLabel}>
              Indicative portfolio value
            </span>
            <strong className={styles.total}>
              {valued.length ? money(total.toString()) : "—"}
            </strong>
            <span className={styles.valueBasis}>
              Highest observed prices · USD
            </span>
          </div>
          <dl className={styles.stats}>
            <div>
              <dt>Holdings</dt>
              <dd>{rows.length}</dd>
            </div>
            <div>
              <dt>Priced</dt>
              <dd>
                {valued.length}
                <span> / {rows.length}</span>
              </dd>
            </div>
            <div>
              <dt>Unpriced</dt>
              <dd>{rows.length - valued.length}</dd>
            </div>
          </dl>
        </section>
        {allocations.length ? (
          <AllocationChart key={address} items={allocations} total={total} />
        ) : (
          <section className={"panel " + styles.noAllocation}>
            <PieChart size={28} />
            <h2>Allocation unavailable</h2>
            <p>No positive market values are available for your holdings.</p>
          </section>
        )}
      </div>
      <section
        className={"panel " + styles.holdings}
        aria-labelledby="holdings-title"
      >
        <div className={styles.tableHeading}>
          <h2 id="holdings-title">Holdings</h2>
          <span>
            {rows.length} token{rows.length === 1 ? "" : "s"}
          </span>
        </div>
        <MarketAttribution context="portfolio" />
        <div className="tableScroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Token / issuer</th>
                <th scope="col" className={styles.numeric}>
                  Quantity
                </th>
                <th scope="col" className={styles.numeric}>
                  Indicative value
                </th>
                <th scope="col" className={styles.numeric}>
                  Highest price
                </th>
                <th scope="col">Highest price on</th>
                <th scope="col">Last trade</th>
                <th scope="col">Market</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.token.mint}>
                  <td>
                    <AssetName
                      id={i.asset}
                      symbol={i.token.symbol}
                      name={i.token.issuerName}
                      image={i.assetImage || null}
                    />
                  </td>
                  <td className={styles.numeric}>{i.quantity}</td>
                  <td className={styles.numeric}>
                    <strong>{money(i.value)}</strong>
                    {i.value === null && <small>Unpriced</small>}
                  </td>
                  <td className={styles.numeric}>{money(i.high?.price)}</td>
                  <td>
                    {i.high ? (
                      <div className={styles.market}>
                        <MarketLogo market={i.high} />
                        <span>
                          {i.high.name}
                          <small>{i.high.kind}</small>
                        </span>
                      </div>
                    ) : (
                      <span className="muted">Unavailable</span>
                    )}
                  </td>
                  <td>
                    <span>{i.high ? stamp(i.high.at) : "—"}</span>
                    {i.high?.flag && (
                      <small className={styles.quality}>Flagged market</small>
                    )}
                  </td>
                  <td>
                    <OutLink url={i.high?.url || null}>View</OutLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
