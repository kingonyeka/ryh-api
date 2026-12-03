-- The Notifications row "Messages from your care team" is now "Messages from your consultation
-- team": move each member's saved choice to the new key.
UPDATE "notification_preferences"
SET "channels" = ("channels" - 'careTeamMessages')
  || jsonb_build_object('consultationTeamMessages', "channels" -> 'careTeamMessages')
WHERE "channels" ? 'careTeamMessages';
