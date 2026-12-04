CREATE TYPE "public"."visit_state" AS ENUM('scheduled', 'waiting', 'admitted', 'in_progress', 'completed', 'no_show', 'missed');--> statement-breakpoint
CREATE TABLE "calendar_feeds" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "cancelled_by" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "visit_state" "visit_state";--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "room_name" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "room_url" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "checked_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "admitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "clinician_joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "running_late_minutes" integer;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "reschedule_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "reminder_day_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "reminder_hour_sent_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_feeds_token_key" ON "calendar_feeds" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "bookings_visit_idx" ON "bookings" USING btree ("status","visit_state","starts_at");--> statement-breakpoint
UPDATE "bookings" SET "visit_state" = 'scheduled' WHERE "status" = 'confirmed' AND "visit_state" IS NULL;
