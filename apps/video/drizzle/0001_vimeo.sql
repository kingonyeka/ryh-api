-- Recreate the enum instead of ADD VALUE, so this runs in the same transaction as 0000 on a new database.
ALTER TYPE "public"."video_status" RENAME TO "video_status_old";--> statement-breakpoint
CREATE TYPE "public"."video_status" AS ENUM('draft', 'processing', 'ready', 'failed', 'published', 'archived');--> statement-breakpoint
ALTER TABLE "videos" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "videos" ALTER COLUMN "status" SET DATA TYPE "public"."video_status" USING "status"::text::"public"."video_status";--> statement-breakpoint
ALTER TABLE "videos" ALTER COLUMN "status" SET DEFAULT 'draft';--> statement-breakpoint
DROP TYPE "public"."video_status_old";--> statement-breakpoint
ALTER TABLE "video_entitlements" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "processing_error" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "archived_at" timestamp with time zone;