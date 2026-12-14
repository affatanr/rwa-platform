import { TradfiDetail } from "@/components/tradfi";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ market?: string | string[] }>;
}) {
  const [{ id }, { market }] = await Promise.all([params, searchParams]);
  return (
    <TradfiDetail
      id={id}
      market={typeof market === "string" ? market : undefined}
    />
  );
}
