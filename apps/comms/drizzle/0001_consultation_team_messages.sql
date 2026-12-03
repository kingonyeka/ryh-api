-- Same rename as identity's: comms' copy of each member's Notifications settings.
UPDATE "notification_settings"
SET "channels" = ("channels" - 'careTeamMessages')
  || jsonb_build_object('consultationTeamMessages', "channels" -> 'careTeamMessages')
WHERE "channels" ? 'careTeamMessages';
