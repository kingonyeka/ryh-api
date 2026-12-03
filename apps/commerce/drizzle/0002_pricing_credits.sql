CREATE TYPE "public"."credit_status" AS ENUM('active', 'used', 'expired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."redemption_status" AS ENUM('reserved', 'applied', 'released');--> statement-breakpoint
ALTER TYPE "public"."currency" ADD VALUE 'GHS';--> statement-breakpoint
ALTER TYPE "public"."currency" ADD VALUE 'KES';--> statement-breakpoint
ALTER TYPE "public"."currency" ADD VALUE 'ZAR';--> statement-breakpoint
CREATE TABLE "credit_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"credit_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"status" "redemption_status" DEFAULT 'reserved' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"currency" "currency" NOT NULL,
	"amount" bigint NOT NULL,
	"remaining" bigint NOT NULL,
	"applies_to" text[] NOT NULL,
	"source_order_id" uuid,
	"source_line_id" uuid,
	"reason" text NOT NULL,
	"status" "credit_status" DEFAULT 'active' NOT NULL,
	"granted_by_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "subtotal" bigint;--> statement-breakpoint
UPDATE "orders" SET "subtotal" = "total";--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "subtotal" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "credit_applied" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "client_secret" text;--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN "installment_amount" bigint;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "credit_for" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "credit_redemptions" ADD CONSTRAINT "credit_redemptions_credit_id_credits_id_fk" FOREIGN KEY ("credit_id") REFERENCES "public"."credits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_redemptions" ADD CONSTRAINT "credit_redemptions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credits" ADD CONSTRAINT "credits_source_order_id_orders_id_fk" FOREIGN KEY ("source_order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_redemptions_order_idx" ON "credit_redemptions" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_redemptions_credit_order_key" ON "credit_redemptions" USING btree ("credit_id","order_id");--> statement-breakpoint
CREATE INDEX "credits_user_idx" ON "credits" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "credits_source_line_key" ON "credits" USING btree ("source_line_id");--> statement-breakpoint
-- The designs' prices: the 12-week Reset is $1,497 in full or 3 × $549; the Fit Consultation's
-- fee counts toward it. Only touches the sample products if they exist (staff can change both).
UPDATE "prices" SET "installment_amount" = CASE "currency" WHEN 'USD' THEN 54900 ELSE 27500000 END
  WHERE "active" AND "max_installments" = 3 AND "installment_amount" IS NULL
  AND "product_id" IN (SELECT "id" FROM "products" WHERE "slug" = '12-week-reset');--> statement-breakpoint
UPDATE "products" SET "credit_for" = '{12-week-reset}' WHERE "slug" = 'fit-consultation' AND "credit_for" = '{}';
