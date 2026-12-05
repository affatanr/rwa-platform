export const volumeWarning =
  "Low trading volume. 24h trading volume is below $2,000 on at least one market. Trade executability is not confirmed.";
export function lowVolume(...volumes: (string | null)[]) {
  return volumes.some(
    (v) =>
      v !== null &&
      v.trim() !== "" &&
      Number.isFinite(+v) &&
      +v >= 0 &&
      +v < 2000,
  );
}
