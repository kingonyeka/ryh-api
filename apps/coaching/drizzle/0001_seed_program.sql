-- The 12-Week Metabolic Reset and its weekly topics (from the designs). Its prices live in
-- commerce (product "12-week-reset"); lessons, assignments and quizzes are added in the admin app.
INSERT INTO "programs" ("slug", "title", "tagline", "description", "product_slug", "weeks", "default_capacity")
VALUES (
  '12-week-reset',
  '12-Week Metabolic Reset',
  'Change your metabolism with a doctor in your corner',
  'Meet Dr. Dieter live every week with up to 14 other people. Learn what is driving your weight, try one change at a time, and get answers as you go.',
  '12-week-reset',
  12,
  15
)
ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint
INSERT INTO "program_weeks" ("program_id", "week", "title")
SELECT p."id", w."week", w."title"
FROM "programs" p
CROSS JOIN (VALUES
  (1, 'Why weight settles in the middle'),
  (2, 'Blood sugar basics'),
  (3, 'Meal timing & cravings'),
  (4, 'Protein & fullness'),
  (5, 'Movement that fits your life'),
  (6, 'Sleep, stress & hunger'),
  (7, 'Eating out & social life'),
  (8, 'Plateaus & mid-point review'),
  (9, 'Strength at home'),
  (10, 'Emotional eating'),
  (11, 'Keeping it off'),
  (12, 'Your plan for life')
) AS w("week", "title")
WHERE p."slug" = '12-week-reset'
ON CONFLICT DO NOTHING;
