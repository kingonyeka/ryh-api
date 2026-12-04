ALTER TYPE "public"."video_status" ADD VALUE 'ready' BEFORE 'published';--> statement-breakpoint
ALTER TYPE "public"."video_status" ADD VALUE 'failed' BEFORE 'published';--> statement-breakpoint
ALTER TABLE "video_entitlements" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "processing_error" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "archived_at" timestamp with time zone;