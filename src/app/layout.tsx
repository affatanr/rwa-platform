import type { Metadata } from "next";
import { Shell } from "@/components/shell";
import "./globals.css";
export const metadata: Metadata = {
  title: "RWAbit · Solana stock scanner",
  description:
    "Compare observed prices of Solana tokenized stocks across spot venues.",
  icons: { icon: "/brand/rwabit-mark.svg" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
