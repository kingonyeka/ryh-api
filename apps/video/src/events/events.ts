/**
 * The event contract with other services. Names end in a version so payloads can evolve.
 *
 * Consumed (from commerce, through RabbitMQ):
 *   commerce.order.paid.v1      { eventId, orderId, userId, items: [{ productType, referenceId }] }
 *                               → for each item with productType "video": grant access to
 *                                 the video whose id = referenceId.
 *   commerce.order.refunded.v1  { eventId, orderId, userId } → revoke that order's access.
 *
 * Published (outbox):
 *   video.access.granted.v1     { userId, videoId, orderId }  → comms: "Your video is ready".
 *   video.completed.v1          { userId, videoId }           → for reports and certificates.
 */
export const ConsumedEvents = {
  orderPaid: 'commerce.order.paid.v1',
  orderRefunded: 'commerce.order.refunded.v1',
} as const;

export const VideoEvents = {
  accessGranted: 'video.access.granted.v1',
  completed: 'video.completed.v1',
} as const;

export type VideoEventType = (typeof VideoEvents)[keyof typeof VideoEvents];
