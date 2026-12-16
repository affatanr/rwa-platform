import { expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { DigestReadCache, type DigestRow } from "../src/db/reads";
import { stock } from "./issuer-fixture";

vi.mock("../src/db/client", () => ({
  sql: () => {
    throw Error("Unexpected external DB access");
  },
}));
vi.mock("../src/db/egress", () => ({ cacheTTL: () => 12000 }));

it("executes PostgreSQL digest deltas for a 572-stock fixture and removes invalidated rows", async () => {
  const pg = await PGlite.create();
  type Payload = {
    id: string;
    name: string;
    listing: typeof stock.listing;
    markets: typeof stock.markets;
  };
  const fixtures: Payload[] = Array.from({ length: 572 }, (_, i) => ({
    id: "fixture-" + i,
    name: "Fixture Stock " + i,
    listing: { ...stock.listing! },
    markets: stock.markets,
  }));
  const cache = new DigestReadCache<Payload>();
  const wire: DigestRow<Payload>[][] = [];
  const load = async (known: Record<string, string>) => {
    const result = await pg.query<DigestRow<Payload>>(
      `with source as (
      select value->>'id' id,value payload from jsonb_array_elements($1::jsonb)
    ), hashed as (
      select id,payload,encode(sha256(convert_to(payload::text,'UTF8')),'hex') digest from source
    ) select id,digest,payload data from hashed where ($2::jsonb->>id) is distinct from digest
    union all select removed.id,null::text digest,null::jsonb data
    from jsonb_object_keys($2::jsonb) removed(id)
    where not exists(select 1 from hashed where hashed.id=removed.id)`,
      [JSON.stringify(fixtures), JSON.stringify(known)],
    );
    wire.push(result.rows);
    return result.rows;
  };
  try {
    expect(await cache.read("all", load)).toHaveLength(572);
    expect(await cache.read("all", load)).toHaveLength(572);
    expect(wire[1]).toEqual([]);
    const baselineBytes = Buffer.byteLength(JSON.stringify(wire[0]));
    fixtures[0].listing = {
      ...fixtures[0].listing!,
      exchange: "Changed listing evidence",
    };
    const changed = await cache.read("all", load);
    expect(wire[2]).toHaveLength(1);
    expect(changed[0].listing?.exchange).toBe("Changed listing evidence");
    fixtures.shift();
    expect(await cache.read("all", load)).toHaveLength(571);
    expect(wire[3]).toEqual([{ id: "fixture-0", digest: null, data: null }]);
    const changedBytes = Buffer.byteLength(JSON.stringify(wire[2]));
    expect(changedBytes).toBeLessThan(baselineBytes / 500);
    console.info("Offline digest fixture JSON bytes (not network usage)", {
      baselineBytes,
      unchangedBytes: Buffer.byteLength(JSON.stringify(wire[1])),
      changedBytes,
      removedBytes: Buffer.byteLength(JSON.stringify(wire[3])),
    });
  } finally {
    await pg.close();
  }
});
