"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Sun, Moon, Wallet, Layers, ArrowUpRight } from "lucide-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocal } from "./state";
import { WalletProvider, useWallet } from "./wallet";
function Header() {
  const path = usePathname(),
    [theme, set] = useLocal("theme", "light");
  const wallet = useWallet();
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return (
    <header>
      <div className="headerInner">
        <Link href="/" aria-label="RWAbit home" className="brand">
          <img
            src={
              "/brand/rwabit-horizontal-" +
              (theme === "dark" ? "dark" : "light") +
              ".svg"
            }
            alt="RWAbit"
          />
        </Link>
        <nav aria-label="Main navigation">
          {[
            ["/", "Overview"],
            ["/assets", "Assets"],
            ["/watchlist", "Watchlist"],
            ["/portfolio", "Portfolio"],
          ].map(([url, label]) => (
            <Link
              key={url}
              aria-current={
                (url === "/" ? path === "/" : path.startsWith(url))
                  ? "page"
                  : undefined
              }
              href={url}
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="headerTools">
          <button
            className="icon"
            aria-label={
              "Switch to " + (theme === "dark" ? "light" : "dark") + " theme"
            }
            onClick={() => set(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <button className="btn walletBtn" onClick={wallet.show}>
            <Wallet size={15} />
            {wallet.address
              ? wallet.address.slice(0, 4) + "…" + wallet.address.slice(-4)
              : "Connect wallet"}
          </button>
        </div>
      </div>
    </header>
  );
}
export function Shell({ children }: { children: ReactNode }) {
  const [qc] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={qc}>
      <WalletProvider>
        <a className="skipLink" href="#main-content">
          Skip to content
        </a>
        <Header />
        <main id="main-content">{children}</main>
        <footer>
          <span>
            <Layers size={14} />
            Solana mainnet
          </span>
          <span>Indicative last-trade prices · USD</span>
          <a
            href="https://www.coingecko.com/en/api"
            rel="noreferrer"
            target="_blank"
          >
            Powered by CoinGecko API <ArrowUpRight size={13} />
          </a>
        </footer>
      </WalletProvider>
    </QueryClientProvider>
  );
}
