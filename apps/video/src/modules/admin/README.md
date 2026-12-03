# admin

Staff only (`requireActorType('staff')` + `requirePermission('videos:manage')`, or
`video_access:manage` for grants; see `packages/auth/src/permissions.ts`), under
`/v1/admin/videos`: create a draft, upload to the video provider (direct upload URL), handle
the provider's "ready" webhook (status → published only when staff publishes), edit, reorder,
archive, and grant a video to a member (`source: "grant"`).
