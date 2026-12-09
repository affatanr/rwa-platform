export const volumeWarning =
  "Low trading volume. 24h trading volume is below $2,000 on at least one market. Trade executability is not confirmed.";
export function lowVolume(...volumes: (string | null | undefined)[]) {
  return volumes.some(
    (v) =>
      typeof v === "string" &&
      v.trim() !== "" &&
      Number.isFinite(+v) &&
      +v >= 0 &&
      +v < 2000,
  );
}
