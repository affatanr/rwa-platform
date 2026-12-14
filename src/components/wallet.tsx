"use client";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import { getWallets } from "@wallet-standard/app";
import { isAddress } from "@solana/addresses";
import { useQueryClient } from "@tanstack/react-query";
import {
  Wallet as WalletIcon,
  ArrowRight,
  Copy,
  Check,
  LogOut,
  LoaderCircle,
  ShieldCheck,
} from "lucide-react";
import { DialogBox } from "./ui";
import styles from "./wallet.module.css";
type StandardWallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
type Account = { address: string; chains: readonly string[] };
const C = createContext<{
  address: string;
  show: () => void;
  disconnect: () => void;
  walletName: string;
  walletIcon: string | null;
}>({
  address: "",
  show: () => {},
  disconnect: () => {},
  walletName: "",
  walletIcon: null,
});
export const useWallet = () => useContext(C);
// Wallet Standard supplies embedded icons. Never load a wallet-controlled remote URL.
function safeIcon(icon: string | undefined) {
  return icon &&
    icon.length <= 500_000 &&
    /^data:image\/(png|webp|jpeg|gif|svg\+xml);base64,[a-z0-9+/=\s]+$/i.test(
      icon,
    )
    ? icon
    : null;
}
export function WalletIdentityIcon({
  icon,
  size = 32,
}: {
  icon: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return icon && failed !== icon ? (
    <img
      className={styles.walletIcon}
      src={icon}
      width={size}
      height={size}
      alt=""
      onError={() => setFailed(icon)}
    />
  ) : (
    <WalletIcon size={size} aria-hidden="true" />
  );
}
export function WalletProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [address, setAddress] = useState(""),
    [open, setOpen] = useState(false),
    [wallet, setWallet] = useState<StandardWallet | null>(null),
    [list, setList] = useState<readonly StandardWallet[]>([]),
    [pending, setPending] = useState<string | null>(null),
    [err, setErr] = useState(""),
    [copied, setCopied] = useState(false);
  const attempt = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const clearBalances = useCallback(() => {
    const predicate = (x: { queryKey: readonly unknown[] }) =>
      String(x.queryKey[1]).startsWith("portfolio?");
    void qc.cancelQueries({ predicate });
    qc.removeQueries({ predicate });
  }, [qc]);
  const invalidateAttempt = useCallback(() => {
    attempt.current++;
  }, []);
  useEffect(() => {
    const w = getWallets();
    const update = () =>
      setList(
        w
          .get()
          .filter(
            (v) =>
              v.chains.includes("solana:mainnet") &&
              "standard:connect" in v.features,
          ),
      );
    const a = w.on("register", update),
      b = w.on("unregister", update);
    update();
    return () => {
      a();
      b();
      invalidateAttempt();
      clearTimeout(copyTimer.current);
    };
  }, [invalidateAttempt]);
  useEffect(() => {
    const events = wallet?.features["standard:events"] as
      | {
          on: (
            event: string,
            cb: (args: { accounts?: readonly Account[] }) => void,
          ) => () => void;
        }
      | undefined;
    return events?.on("change", ({ accounts }) => {
      if (!accounts) return;
      const next =
        accounts.find(
          (a) => a.chains.includes("solana:mainnet") && isAddress(a.address),
        )?.address || "";
      clearBalances();
      setAddress(next);
      setCopied(false);
      if (!next) setWallet(null);
    });
  }, [wallet, clearBalances]);
  const disconnect = useCallback(() => {
    attempt.current++;
    const f = wallet?.features["standard:disconnect"] as
      { disconnect?: () => Promise<void> } | undefined;
    try {
      void f?.disconnect?.().catch(() => {});
    } catch {}
    clearBalances();
    setWallet(null);
    setAddress("");
    setOpen(false);
    setPending(null);
    setCopied(false);
    setErr("");
  }, [wallet, clearBalances]);
  async function connect(w: StandardWallet) {
    const id = ++attempt.current;
    setPending(w.name);
    setErr("");
    try {
      const f = w.features["standard:connect"] as {
        connect: () => Promise<{ accounts: readonly Account[] }>;
      };
      const r = await f.connect();
      if (id !== attempt.current) return;
      const a = r.accounts.find(
        (a) => a.chains.includes("solana:mainnet") && isAddress(a.address),
      );
      if (!a) throw Error();
      clearBalances();
      setWallet(w);
      setAddress(a.address);
      setOpen(false);
    } catch {
      if (id === attempt.current)
        setErr(
          "Connection was not completed. Unlock your wallet and try again.",
        );
    } finally {
      if (id === attempt.current) setPending(null);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setErr("");
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr("Could not copy the address. Select and copy it below.");
    }
  }
  return (
    <C.Provider
      value={{
        address,
        show: () => {
          setErr("");
          setCopied(false);
          setOpen(true);
        },
        disconnect,
        walletName: wallet?.name || "",
        walletIcon: safeIcon(wallet?.icon),
      }}
    >
      {children}
      <DialogBox
        label={address ? "Your account" : "Connect a wallet"}
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (!value) {
            attempt.current++;
            setPending(null);
          }
        }}
      >
        <div className={styles.body}>
          {address ? (
            <>
              <div className={styles.accountIdentity}>
                <WalletIdentityIcon icon={safeIcon(wallet?.icon)} size={48} />
                <div>
                  <strong>{wallet?.name || "Solana wallet"}</strong>
                  <span className={styles.connected}>
                    <i />
                    Connected
                  </span>
                </div>
              </div>
              <div className={styles.address}>
                <small>Solana address</small>
                <code>{address}</code>
              </div>
              <div className={styles.accountActions}>
                <button className="btn" onClick={copy}>
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                  {copied ? "Copied" : "Copy address"}
                </button>
                <button className="btn" onClick={disconnect}>
                  <LogOut size={16} />
                  Disconnect
                </button>
              </div>
              <span className="sr-only" role="status">
                {copied ? "Address copied" : ""}
              </span>
            </>
          ) : (
            <>
              <p className={styles.intro}>Choose your Solana wallet.</p>
              <div className={styles.choices} aria-busy={!!pending}>
                {list.map((w) => (
                  <button
                    key={w.name}
                    className={styles.choice}
                    disabled={!!pending}
                    onClick={() => void connect(w)}
                  >
                    <WalletIdentityIcon icon={safeIcon(w.icon)} />
                    <span>
                      <strong>{w.name}</strong>
                      <small>
                        {pending === w.name
                          ? "Confirm in your wallet…"
                          : "Installed"}
                      </small>
                    </span>
                    {pending === w.name ? (
                      <LoaderCircle className={styles.spinner} size={18} />
                    ) : (
                      <ArrowRight size={18} />
                    )}
                  </button>
                ))}
              </div>
              {!list.length && (
                <div className={styles.noWallet}>
                  <WalletIcon size={28} />
                  <strong>No supported wallet detected</strong>
                  <p>
                    Open this page in a Solana wallet browser, or enable a
                    compatible wallet extension and refresh.
                  </p>
                </div>
              )}
              <div className={styles.readOnly}>
                <ShieldCheck size={16} />
                <span>
                  Public balances only. No signatures or transactions.
                </span>
              </div>
            </>
          )}
          {err && (
            <p role="alert" className={styles.error}>
              {err}
            </p>
          )}
        </div>
      </DialogBox>
    </C.Provider>
  );
}
