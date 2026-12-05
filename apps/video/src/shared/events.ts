/**
 * The event contract with other services. Names end in a version so payloads can evolve.
 *
 * Consumed (through RabbitMQ, queue `video.events`):
 *   commerce.order.confirmed.v1   { orderId, userId, lines: [{ kind, refId }] } (paid)
 *                                 → each line with kind "video": access to the video whose id
 *                                   or slug is refId. userId null (guest): waits for the account.
 *   commerce.order.reinstated.v1  same → access again (after a suspension)
 *   commerce.order.refunded.v1    { orderId } → that order's access is taken away
 *   identity.guest.provisioned.v1 { userId, orderId } → a guest's access moves to their account
 *   coaching.replay.recorded.v1   { sessionId, cohortId, week, title, downloadUrl, durationSeconds }
 *                                 → Vimeo fetches the class recording (pull upload)
 *
 * Published (outbox):
 *   video.access.granted.v1   { userId, videoId, title, slug, source } → comms: "Your video is ready"
 *   video.completed.v1        { userId, videoId, title } → coaching, reports, certificates
 *   video.replay.ready.v1     { sessionId, videoId, playerUrl, durationSeconds, thumbnailUrl }
 *                             → coaching: "Watch replay"
 *   video.replay.failed.v1    { sessionId, videoId, reason } → coaching marks the replay failed
 */
export const ConsumedEvents = {
  orderConfirmed: 'commerce.order.confirmed.v1',
  orderReinstated: 'commerce.order.reinstated.v1',
  orderRefunded: 'commerce.order.refunded.v1',
  guestProvisioned: 'identity.guest.provisioned.v1',
  replayRecorded: 'coaching.replay.recorded.v1',
} as const;

export const VideoEvents = {
  accessGranted: 'video.access.granted.v1',
  completed: 'video.completed.v1',
  replayReady: 'video.replay.ready.v1',
  replayFailed: 'video.replay.failed.v1',
} as const;

export type VideoEventType = (typeof VideoEvents)[keyof typeof VideoEvents];
