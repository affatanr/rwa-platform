import {
  pgSchema,
  text,
  integer,
  bigint,
  numeric,
  boolean,
  timestamp,
  jsonb,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";
export const schema = pgSchema("rwabit");
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" });
export const assets = schema
  .table(
    "asset",
    {
      id: text().primaryKey(),
      name: text().notNull(),
      symbol: text().notNull(),
      data: jsonb().notNull(),
      tokens: jsonb().default([]).notNull(),
      mapped: time("mapped"),
      scanned: time("scanned"),
      verified: boolean().notNull().default(false),
      schedule: jsonb(),
      due: time("due").defaultNow().notNull(),
      partial: boolean().default(true).notNull(),
      tier: integer().default(2).notNull(),
    },
    (t) => [index().on(t.due)],
  )
  .enableRLS();
export const markets = schema
  .table(
    "market",
    {
      id: text().primaryKey(),
      asset: text()
        .references(() => assets.id)
        .notNull(),
      mint: text().notNull(),
      venue: text().notNull(),
      data: jsonb().notNull(),
      observed: time("observed").notNull(),
    },
    (t) => [index().on(t.asset), index().on(t.mint), index().on(t.venue)],
  )
  .enableRLS();
export const samples = schema
  .table(
    "sample",
    {
      market: text()
        .references(() => markets.id)
        .notNull(),
      at: time("at").notNull(),
      price: numeric().notNull(),
    },
    (t) => [primaryKey({ columns: [t.market, t.at] }), index().on(t.at)],
  )
  .enableRLS();
export const hourly = schema
  .table(
    "hourly",
    {
      market: text()
        .references(() => markets.id)
        .notNull(),
      hour: time("hour").notNull(),
      open: numeric().notNull(),
      high: numeric().notNull(),
      low: numeric().notNull(),
      close: numeric().notNull(),
      count: integer().notNull(),
      first: time("first").notNull(),
      last: time("last").notNull(),
    },
    (t) => [primaryKey({ columns: [t.market, t.hour] }), index().on(t.hour)],
  )
  .enableRLS();
export const routes = schema
  .table(
    "route",
    {
      id: text().primaryKey(),
      asset: text()
        .references(() => assets.id)
        .notNull(),
      mode: text().notNull(),
      lower: text()
        .references(() => markets.id)
        .notNull(),
      higher: text()
        .references(() => markets.id)
        .notNull(),
      since: time("since").notNull(),
      seen: time("seen").notNull(),
      closed: time("closed"),
      data: jsonb().notNull(),
      spread: numeric().notNull(),
    },
    (t) => [
      index().on(t.asset),
      index().on(t.mode, t.closed, t.spread),
      index().on(t.closed),
    ],
  )
  .enableRLS();
export const control = schema
  .table("control", {
    id: text().primaryKey(),
    data: jsonb().notNull(),
    at: time("at").defaultNow().notNull(),
  })
  .enableRLS();
export const runs = schema
  .table(
    "scan",
    {
      id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
      asset: text(),
      at: time("at").defaultNow().notNull(),
      pages: integer().notNull(),
      partial: boolean().notNull(),
      outcome: text().notNull(),
    },
    (t) => [index().on(t.at)],
  )
  .enableRLS();
export const quotas = schema
  .table("quota", {
    period: text().primaryKey(),
    periodEnd: time("period_end"),
    service: integer().notNull().default(0),
    used: integer().notNull().default(0),
    ceiling: integer().notNull().default(0),
    minute: time("minute"),
    attempts: integer().notNull().default(0),
    checked: time("checked"),
    rate: integer().notNull().default(1),
    discovery: integer().notNull().default(0),
  })
  .enableRLS();

export const tierActivity = schema
  .table(
    "tier_activity",
    {
      id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
      asset: text().notNull(),
      at: time("at").notNull().defaultNow(),
      data: jsonb().notNull(),
    },
    (t) => [index().on(t.at)],
  )
  .enableRLS();
