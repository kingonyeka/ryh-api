-- Two active bookings (held or confirmed) of the same clinician can never overlap, even when two
-- members click the same time at the same moment: Postgres refuses the second one.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_no_overlap"
  EXCLUDE USING gist ("clinician_id" WITH =, tstzrange("starts_at", "ends_at") WITH &&)
  WHERE ("status" IN ('held', 'confirmed'));--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_time_order" CHECK ("ends_at" > "starts_at");--> statement-breakpoint
-- Dr. Dieter and his default week (editable in the admin app): Mon, Tue, Wed, Fri and Sat,
-- 09:00-12:00 and 13:00-17:00 New York time. Thursday and Sunday closed.
INSERT INTO "clinicians" ("key", "display_name", "title", "time_zone")
VALUES ('dr-dieter', 'Dr. Dieter', 'Lead physician', 'America/New_York')
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
INSERT INTO "availability_rules" ("clinician_id", "weekday", "start_minute", "end_minute")
SELECT c.id, d.weekday, b.start_minute, b.end_minute
FROM "clinicians" c
CROSS JOIN (VALUES (1), (2), (3), (5), (6)) AS d(weekday)
CROSS JOIN (VALUES (540, 720), (780, 1020)) AS b(start_minute, end_minute)
WHERE c.key = 'dr-dieter'
  AND NOT EXISTS (SELECT 1 FROM "availability_rules" r WHERE r.clinician_id = c.id);
