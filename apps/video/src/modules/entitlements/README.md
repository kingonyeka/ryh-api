# entitlements

RabbitMQ consumers for `commerce.order.paid.v1` (grant access to each item with
`productType: "video"`) and `commerce.order.refunded.v1` (revoke that order's access).
Record every handled `eventId` in `processed_events` in the same transaction, so a repeated
event does nothing. Publish `video.access.granted.v1` through the outbox.

Also: `GET /v1/videos/library` 🔑, the member's bought videos ("My videos").
