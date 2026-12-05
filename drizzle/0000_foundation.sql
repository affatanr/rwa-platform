CREATE SCHEMA "rwabit";
--> statement-breakpoint
CREATE TABLE "rwabit"."asset" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"data" jsonb NOT NULL,
	"tokens" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mapped" timestamp with time zone,
	"scanned" timestamp with time zone,
	"due" timestamp with time zone DEFAULT now() NOT NULL,
	"partial" boolean DEFAULT true NOT NULL,
	"tier" integer DEFAULT 2 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rwabit"."asset" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rwabit"."control" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rwabit"."control" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rwabit"."hourly" (
	"market" text NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"open" numeric NOT NULL,
	"high" numeric NOT NULL,
	"low" numeric NOT NULL,
	"close" numeric NOT NULL,
	"count" integer NOT NULL,
	"first" timestamp with time zone NOT NULL,
	"last" timestamp with time zone NOT NULL,
	CONSTRAINT "hourly_market_hour_pk" PRIMARY KEY("market","hour")
);
--> statement-breakpoint
ALTER TABLE "rwabit"."hourly" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rwabit"."market" (
	"id" text PRIMARY KEY NOT NULL,
	"asset" text NOT NULL,
	"mint" text NOT NULL,
	"venue" text NOT NULL,
	"data" jsonb NOT NULL,
	"observed" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rwabit"."market" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rwabit"."quota" (
	"period" text PRIMARY KEY NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"ceiling" integer DEFAULT 0 NOT NULL,
	"minute" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"checked" timestamp with time zone,
	"rate" integer DEFAULT 1 NOT NULL,
	"discovery" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rwabit"."quota" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rwabit"."route" (
	"id" text PRIMARY KEY NOT NULL,
	"asset" text NOT NULL,
	"mode" text NOT NULL,
	"lower" text NOT NULL,
	"higher" text NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"seen" timestamp with time zone NOT NULL,
	"closed" timestamp with time zone,
	"data" jsonb NOT NULL,
	"spread" numeric NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rwabit"."route" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rwabit"."scan" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rwabit"."scan_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"asset" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"pages" integer NOT NULL,
	"partial" boolean NOT NULL,
	"outcome" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rwabit"."scan" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rwabit"."sample" (
	"market" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"price" numeric NOT NULL,
	CONSTRAINT "sample_market_at_pk" PRIMARY KEY("market","at")
);
--> statement-breakpoint
ALTER TABLE "rwabit"."sample" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rwabit"."hourly" ADD CONSTRAINT "hourly_market_market_id_fk" FOREIGN KEY ("market") REFERENCES "rwabit"."market"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rwabit"."market" ADD CONSTRAINT "market_asset_asset_id_fk" FOREIGN KEY ("asset") REFERENCES "rwabit"."asset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rwabit"."route" ADD CONSTRAINT "route_asset_asset_id_fk" FOREIGN KEY ("asset") REFERENCES "rwabit"."asset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rwabit"."route" ADD CONSTRAINT "route_lower_market_id_fk" FOREIGN KEY ("lower") REFERENCES "rwabit"."market"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rwabit"."route" ADD CONSTRAINT "route_higher_market_id_fk" FOREIGN KEY ("higher") REFERENCES "rwabit"."market"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rwabit"."sample" ADD CONSTRAINT "sample_market_market_id_fk" FOREIGN KEY ("market") REFERENCES "rwabit"."market"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_due_index" ON "rwabit"."asset" USING btree ("due");--> statement-breakpoint
CREATE INDEX "hourly_hour_index" ON "rwabit"."hourly" USING btree ("hour");--> statement-breakpoint
CREATE INDEX "market_asset_index" ON "rwabit"."market" USING btree ("asset");--> statement-breakpoint
CREATE INDEX "market_mint_index" ON "rwabit"."market" USING btree ("mint");--> statement-breakpoint
CREATE INDEX "market_venue_index" ON "rwabit"."market" USING btree ("venue");--> statement-breakpoint
CREATE INDEX "route_asset_index" ON "rwabit"."route" USING btree ("asset");--> statement-breakpoint
CREATE INDEX "route_mode_closed_spread_index" ON "rwabit"."route" USING btree ("mode","closed","spread");--> statement-breakpoint
CREATE INDEX "route_closed_index" ON "rwabit"."route" USING btree ("closed");--> statement-breakpoint
CREATE INDEX "scan_at_index" ON "rwabit"."scan" USING btree ("at");--> statement-breakpoint
CREATE INDEX "sample_at_index" ON "rwabit"."sample" USING btree ("at");
--> statement-breakpoint
REVOKE ALL ON SCHEMA rwabit FROM PUBLIC;
--> statement-breakpoint
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
 EXECUTE format('REVOKE ALL ON SCHEMA rwabit FROM %I',r);
 EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA rwabit FROM %I',r);
 EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA rwabit REVOKE ALL ON TABLES FROM %I',r);
 END IF;
 END LOOP;
END $$;
