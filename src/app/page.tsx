import { Suspense } from "react";
import { Scanner } from "@/components/scanner";
export default function Page() {
  return (
    <Suspense>
      <Scanner />
    </Suspense>
  );
}
