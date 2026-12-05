CREATE TYPE "public"."video_origin" AS ENUM('catalog', 'coaching_replay');--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "origin" "video_origin" DEFAULT 'catalog' NOT NULL;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "origin_ref" text;--> statement-breakpoint
CREATE UNIQUE INDEX "videos_origin_ref_key" ON "videos" USING btree ("origin_ref");