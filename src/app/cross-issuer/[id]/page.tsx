import { CrossDetail } from "@/components/cross-detail";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ quote?: string }>;
}) {
  const [{ id }, { quote }] = await Promise.all([params, searchParams]);
  return (
    <CrossDetail
      id={id}
      initialQuote={quote === "tether" || quote === "usd-coin" ? quote : ""}
    />
  );
}
