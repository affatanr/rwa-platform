import { afterAll, beforeAll, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import postgres from "postgres";
import { NextRequest } from "next/server";
import { GET } from "../src/app/api/[...path]/route";
import { coverageSchema } from "../src/db/readiness";
let pg: PGlite, socket: PGLiteSocketServer, db: ReturnType<typeof postgres>;
vi.mock("../src/db/client", () => ({ sql: () => db }));
const request = (path: string) => {
  const url = new URL("http://localhost/api/" + path);
  return GET(new NextRequest(url), {
    params: Promise.resolve({ path: url.pathname.slice(5).split("/") }),
  });
};
beforeAll(async () => {
  pg = await PGlite.create();
  socket = new PGLiteSocketServer({ db: pg, host: "127.0.0.1", port: 0 });
  await socket.start();
  db = postgres("postgres://postgres@" + socket.getServerConn() + "/postgres", {
    max: 1,
    prepare: false,
    onnotice: () => {},
  });
});
afterAll(async () => {
  await db?.end();
  await socket?.stop();
  await pg?.close();
});
it("separates unavailable, foundation-only, and migrated HTTP reads without publishing legacy data", async () => {
  expect((await request("overview")).status).toBe(503);
  await pg.exec(readFileSync("drizzle/0000_foundation.sql", "utf8"));
  await db`insert into rwabit.asset(id,name,symbol,tokens,data) values('legacy','Legacy','OLD','[{}]','{}')`;
  expect(await coverageSchema(db)).toBe("pending");
  const load = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("Unexpected provider call"));
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  try {
    for (const path of [
      "overview",
      "quotes",
      "venues",
      "assets?page=2&pageSize=50",
      "opportunities",
      "watchlist",
      "portfolio?address=11111111111111111111111111111111",
    ]) {
      const r = await request(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("X-RWAbit-Coverage")).toBe("pending");
      const data = await r.json();
      if (path === "quotes" || path === "venues") expect(data).toEqual([]);
      else if (path === "overview")
        expect(data).toMatchObject({
          stocks: null,
          asOf: null,
          coverage: "pending",
        });
      else expect(data).toMatchObject({ items: [], coverage: "pending" });
      if (path.startsWith("assets?"))
        expect(data).toMatchObject({ page: 2, pageSize: 50, total: 0 });
    }
    expect((await request("opportunities/legacy")).status).toBe(503);
    expect((await request("unknown")).status).toBe(404);
    expect(load).not.toHaveBeenCalled();
    expect((await db`select count(*)::int n from rwabit.control`)[0].n).toBe(0);
    await pg.exec(readFileSync("drizzle/0001_coverage_schedule.sql", "utf8"));
    clock.mockReturnValue(start + 30000);
    for (const path of [
      "overview",
      "quotes",
      "venues",
      "assets",
      "opportunities",
    ]) {
      const r = await request(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("X-RWAbit-Coverage")).toBe("ready");
      if (path === "overview")
        expect(await r.json()).toMatchObject({ stocks: 0, opportunities: 0 });
    }
    expect((await request("assets/legacy")).status).toBe(404);
  } finally {
    clock.mockRestore();
    load.mockRestore();
  }
});
