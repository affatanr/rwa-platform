CREATE TABLE "rwabit"."tier_activity" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rwabit"."tier_activity_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"asset" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rwabit"."tier_activity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rwabit"."asset" ADD COLUMN "verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rwabit"."asset" ADD COLUMN "schedule" jsonb;--> statement-breakpoint
ALTER TABLE "rwabit"."quota" ADD COLUMN "period_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rwabit"."quota" ADD COLUMN "service" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "tier_activity_at_index" ON "rwabit"."tier_activity" USING btree ("at");
--> statement-breakpoint
CREATE VIEW rwabit.eligible_asset WITH (security_invoker=true) AS
 SELECT * FROM rwabit.asset WHERE verified AND tokens <> '[]' AND (data->'listing'->>'expires')::timestamptz > now();
--> statement-breakpoint
CREATE VIEW rwabit.eligible_market WITH (security_invoker=true) AS
 SELECT m.* FROM rwabit.market m JOIN rwabit.eligible_asset a ON a.id=m.asset
 WHERE m.data->>'quoteId' IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(a.tokens) t WHERE t->>'mint'=m.mint AND t->>'id'=m.data->>'coin');
--> statement-breakpoint
CREATE VIEW rwabit.eligible_route WITH (security_invoker=true) AS
 SELECT r.* FROM rwabit.route r JOIN rwabit.eligible_market l ON l.id=r.lower JOIN rwabit.eligible_market h ON h.id=r.higher
 WHERE r.data->'low'->>'quoteId'=r.data->'high'->>'quoteId' AND (r.mode='issuer' OR l.data->>'family'<>h.data->>'family');
--> statement-breakpoint
REVOKE ALL ON rwabit.eligible_asset,rwabit.eligible_market,rwabit.eligible_route,rwabit.tier_activity FROM PUBLIC;
