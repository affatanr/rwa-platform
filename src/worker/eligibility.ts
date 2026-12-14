import directory from "./listed-equities.json";

const excluded =
  /pre[-\s]?ipo|prestocks|private (company|equity|shares)|perpetual|futures|synthetic|leveraged|\betf\b/i;
export const preIPO = (id: string, name: string) =>
  /pre[-\s]?ipo|prestocks/i.test(id + " " + name);
export const listedThrough = Date.parse(directory.asOf) + 14 * 86400000;
type Directory = { asOf: string; equities: Record<string, string[]> };
let active: Directory = directory;
export const activeDirectory = () => active;
export function activateDirectory(next: Directory) {
  active = next;
}
export function company(name: string) {
  return name
    .toLowerCase()
    .split(
      /\b(?:class [a-z]\b|common stock|common shares|ordinary shares|capital stock)/,
    )[0]
    .replace(/&/g, "and")
    .replace(
      /\b(incorporated|inc|pbc|corporation|corp|plc|ltd|limited|company|co)\b/g,
      "",
    )
    .replace(/[^a-z0-9]/g, "");
}
export function listing(
  id: string,
  name: string,
  symbol: string,
  now = Date.now(),
  source: Directory = active,
) {
  const listings = source.equities,
    expires = Date.parse(source.asOf) + 14 * 86400000;
  if (
    now >= expires ||
    excluded.test(id + " " + name) ||
    !Object.hasOwn(listings, symbol.toUpperCase())
  )
    return null;
  const [security, exchange] = listings[symbol.toUpperCase()];
  const shareClass = name.match(/\bclass ([a-z])\b/i)?.[1];
  if (
    shareClass &&
    shareClass.toUpperCase() !==
      security.match(/\bclass ([a-z])\b/i)?.[1]?.toUpperCase()
  )
    return null;
  const legalName =
    id === "spacex" && symbol.toUpperCase() === "SPCX" && name === "SpaceX"
      ? "Space Exploration Technologies"
      : name;
  if (!company(legalName) || company(legalName) !== company(security))
    return null;
  return {
    security,
    exchange,
    asOf: source.asOf,
    expires: new Date(expires).toISOString(),
  };
}
// These issuer product families issue listed-stock representations. A new family
// requires a product review. Cross-issuer economic equivalence is reviewed separately.
const products: Record<string, RegExp> = {
  "xstocks-ecosystem": /\bxstock\b/i,
  "ondo-tokenized-assets": /\(ondo tokenized(?: stock)?\)/i,
  "securitize-ecosystem": /\(securitize tokenized stock\)/i,
  "backpack-securities-ecosystem": /\(backpack securities\)/i,
};
export const supportedIssuers = Object.keys(products);
export function eligibleProduct(issuer: string, id: string, name: string) {
  if (excluded.test([issuer, id, name].join(" "))) return false;
  return Object.hasOwn(products, issuer) && products[issuer].test(name);
}
