"use client";
import {
  Star,
  ScanLine,
  ChevronLeft,
  ChevronRight,
  X,
  ArrowUpRight,
} from "lucide-react";
import { Dialog } from "radix-ui";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useLocal } from "./state";
export function StarButton({
  id,
  kind,
}: {
  id: string;
  kind: "stocks" | "routes";
}) {
  const [ids, set] = useLocal<string[]>(kind, []);
  const saved = ids.includes(id);
  return (
    <button
      className={"icon star " + (saved ? "saved" : "")}
      aria-label={(saved ? "Remove from" : "Add to") + " watchlist"}
      aria-pressed={saved}
      onClick={(e) => {
        e.stopPropagation();
        set(saved ? ids.filter((x) => x !== id) : [...ids, id].slice(-300));
      }}
    >
      <Star size={16} fill={saved ? "currentColor" : "none"} />
    </button>
  );
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="emptyIcon">
        <ScanLine size={24} />
      </span>
      <strong>{title}</strong>
      <p>{children}</p>
    </div>
  );
}
export function DialogBox({
  label,
  trigger,
  children,
  open,
  onOpenChange,
}: {
  label: string;
  trigger?: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (b: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content aria-describedby={undefined} className="dialog">
          <div className="dialogHead">
            <Dialog.Title>{label}</Dialog.Title>
            <Dialog.Close aria-label="Close" className="icon">
              <X size={18} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Pager({
  page,
  size,
  total,
  setPage,
  setSize,
}: {
  page: number;
  size: number;
  total: number;
  setPage: (p: number) => void;
  setSize: (s: number) => void;
}) {
  return (
    <div className="pager">
      <span>
        {total
          ? (page - 1) * size +
            1 +
            "–" +
            Math.min(page * size, total) +
            " of " +
            total
          : "0 results"}
      </span>
      <div>
        <label>
          Rows{" "}
          <select value={size} onChange={(e) => setSize(+e.target.value)}>
            {[25, 50, 100].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button
          className="icon"
          aria-label="Previous page"
          disabled={page === 1}
          onClick={() => setPage(page - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          className="icon"
          aria-label="Next page"
          disabled={page * size >= total}
          onClick={() => setPage(page + 1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
export function AssetName({
  id,
  symbol,
  name,
  image,
  priority,
}: {
  priority?: string | null;
  id: string;
  symbol: string;
  name: string;
  image: string | null;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <Link className="assetName" href={"/assets/" + encodeURIComponent(id)}>
      {image && failed !== image ? (
        <img
          src={image}
          onError={() => setFailed(image)}
          alt=""
          width="30"
          height="30"
          referrerPolicy="no-referrer"
        />
      ) : (
        <b className="tile">{symbol.slice(0, 2)}</b>
      )}
      <span>
        <b>
          {symbol}
          {priority === "HOT" && (
            <span className="tierFire" role="img" aria-label="HOT priority">
              🔥
            </span>
          )}
          {priority === "WARM" && (
            <span className="sr-only"> WARM priority</span>
          )}
        </b>
        <small>{name}</small>
      </span>
    </Link>
  );
}
export function OutLink({
  url,
  children,
}: {
  url: string | null;
  children: ReactNode;
}) {
  return url ? (
    <a
      className="external"
      target="_blank"
      rel="noopener noreferrer"
      href={url}
    >
      {children}
      <ArrowUpRight size={13} />
    </a>
  ) : (
    <span className="muted">Link unavailable</span>
  );
}
