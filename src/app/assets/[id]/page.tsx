import { AssetDetail } from "@/components/pages";
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <AssetDetail id={(await params).id} />;
}
