"use client";
import { useState } from "react";
import { issuerNames } from "./priority";
import type { Leg } from "@/lib/model";
import { money } from "@/lib/money";
import { Badge } from "./primitives/badge";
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
function nativePrice(value: string | undefined, quote: string) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return (
    Number(value).toLocaleString("en-US", { maximumFractionDigits: 6 }) +
    " " +
    quote
  );
}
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
