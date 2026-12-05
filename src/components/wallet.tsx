"use client";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  type ReactNode,
} from "react";
import { getWallets } from "@wallet-standard/app";
import { isAddress } from "@solana/addresses";
import { Wallet as WalletIcon } from "lucide-react";
import { DialogBox } from "./ui";
type StandardWallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
type Account = { address: string; chains: readonly string[] };
const C = createContext<{
  address: string;
  show: () => void;
  disconnect: () => void;
}>({ address: "", show: () => {}, disconnect: () => {} });
export const useWallet = () => useContext(C);
export function WalletProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState(""),
    [open, setOpen] = useState(false),
    [wallet, setWallet] = useState<StandardWallet | null>(null),
    [list, setList] = useState<readonly StandardWallet[]>([]),
    [input, setInput] = useState(""),
    [err, setErr] = useState("");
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
    };
  }, []);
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
      if (accounts)
        setAddress(
          accounts.find((a) => a.chains.includes("solana:mainnet"))?.address ||
            "",
        );
    });
  }, [wallet]);
  const disconnect = useCallback(() => {
    const f = wallet?.features["standard:disconnect"] as
      { disconnect?: () => Promise<void> } | undefined;
    void f?.disconnect?.().catch(() => {});
    setWallet(null);
    setAddress("");
    setInput("");
  }, [wallet]);
  async function connect(w: StandardWallet) {
    try {
      const f = w.features["standard:connect"] as {
        connect: () => Promise<{ accounts: readonly Account[] }>;
      };
      const r = await f.connect();
      const a = r.accounts.find(
        (a) => a.chains.includes("solana:mainnet") && isAddress(a.address),
      );
      if (!a) throw Error();
      setWallet(w);
      setAddress(a.address);
      setOpen(false);
    } catch {
      setErr("Wallet connection unavailable.");
    }
  }
  return (
    <C.Provider
      value={{
        address,
        show: () => {
          setErr("");
          setOpen(true);
        },
        disconnect,
      }}
    >
      {children}
      <DialogBox label="Read-only wallet" open={open} onOpenChange={setOpen}>
        <p>
          Connect a Solana wallet or enter a public address to view
          tokenized-stock balances.
        </p>
        {list.map((w) => (
          <button
            className="btn walletChoice"
            key={w.name}
            onClick={() => connect(w)}
          >
            <WalletIcon size={16} />
            {w.name}
          </button>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!isAddress(input.trim())) {
              setErr("Enter a valid Solana public address.");
              return;
            }
            setWallet(null);
            setAddress(input.trim());
            setOpen(false);
          }}
        >
          <label className="field">
            Public address
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="Solana address"
            />
          </label>
          {err && <p role="alert">{err}</p>}
          <button className="btn primary">View balances</button>
        </form>
      </DialogBox>
    </C.Provider>
  );
}
