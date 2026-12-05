<!-- Generated from tools/generators/service/services.json — run `pnpm gen:service --docs-only`. -->

# Events

Services change each other's state only through events (or the owning service's API). Every event is published through the producer's **transactional outbox** and consumed **idempotently** through the consumer's inbox, so it is delivered at least once and processed exactly once. The Audit service consumes every event.

## Who sends what to whom

```mermaid
flowchart LR
    identity["Identity & Access"]
    client_profile["Client Profile"]
    assessment["Assessment"]
    catalogue["Catalogue & Pricing"]
    orders["Orders & Checkout"]
    payments["Payments"]
    scheduling["Scheduling & Booking"]
    consultation["Consultation"]
    video["Video Streaming"]
    media["Media & Streaming"]
    learning["Learning"]
    health_tracking["Health Tracking"]
    ai["AI"]
    messaging["Messaging"]
    notifications["Notifications"]
    files["Files & Documents"]
    reviews["Reviews & Feedback"]
    analytics["Reports & Analytics"]
    orders -- "order.paid" --> identity
    orders -- "order.paid, order.cancelled" --> scheduling
    orders -- "order.paid" --> video
    orders -- "order.paid" --> learning
    orders -- "order.paid" --> notifications
    orders -- "order.paid" --> analytics
    identity -- "user.registered" --> client_profile
    identity -- "user.registered" --> assessment
    identity -- "user.registered" --> notifications
    identity -- "user.registered" --> analytics
    assessment -- "assessment.completed" --> client_profile
    payments -- "payment.succeeded, payment.failed +1" --> orders
    payments -- "refund.succeeded" --> video
    payments -- "refund.succeeded" --> learning
    payments -- "refund.succeeded" --> notifications
    payments -- "refund.succeeded" --> analytics
    scheduling -- "booking.held" --> orders
    orders -- "refund.requested" --> payments
    scheduling -- "booking.confirmed" --> consultation
    scheduling -- "booking.confirmed, booking.rescheduled +2" --> notifications
    scheduling -- "booking.confirmed" --> analytics
    ai -- "report.drafted" --> consultation
    client_profile -- "consent.revoked" --> consultation
    learning -- "content.published" --> media
    media -- "media.ready" --> learning
    media -- "media.ready" --> ai
    learning -- "enrolment.activated" --> health_tracking
    learning -- "enrolment.activated, course.completed" --> analytics
    consultation -- "report.approved" --> messaging
    consultation -- "report.approved" --> notifications
    reviews -- "feedback.negative" --> messaging
    health_tracking -- "symptom.reported" --> messaging
    learning -- "week.unlocked" --> notifications
    messaging -- "message.sent" --> notifications
    consultation -- "consultation.ended" --> reviews
```

## Event catalogue

| Event                  | Producer             | Consumers                                                                                                     |
| ---------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `access.granted`       | Identity & Access    | Audit                                                                                                         |
| `access.requested`     | Identity & Access    | Audit                                                                                                         |
| `assessment.completed` | Assessment           | Client Profile, Audit                                                                                         |
| `booking.cancelled`    | Scheduling & Booking | Notifications, Audit                                                                                          |
| `booking.confirmed`    | Scheduling & Booking | Consultation, Notifications, Reports & Analytics, Audit                                                       |
| `booking.held`         | Scheduling & Booking | Orders & Checkout, Audit                                                                                      |
| `booking.rescheduled`  | Scheduling & Booking | Notifications, Audit                                                                                          |
| `captions.drafted`     | Media & Streaming    | Audit                                                                                                         |
| `checkin.completed`    | Health Tracking      | Audit                                                                                                         |
| `consent.granted`      | Client Profile       | Audit                                                                                                         |
| `consent.revoked`      | Client Profile       | Consultation, Audit                                                                                           |
| `consultation.ended`   | Consultation         | Reviews & Feedback, Audit                                                                                     |
| `consultation.started` | Consultation         | Audit                                                                                                         |
| `content.published`    | Learning             | Media & Streaming, Audit                                                                                      |
| `content.submitted`    | Learning             | Audit                                                                                                         |
| `conversion.sent`      | Reports & Analytics  | Audit                                                                                                         |
| `course.completed`     | Learning             | Reports & Analytics, Audit                                                                                    |
| `credit.expired`       | Orders & Checkout    | Audit                                                                                                         |
| `credit.issued`        | Orders & Checkout    | Audit                                                                                                         |
| `doctor.running_late`  | Scheduling & Booking | Notifications, Audit                                                                                          |
| `enrolment.activated`  | Learning             | Health Tracking, Reports & Analytics, Audit                                                                   |
| `feedback.negative`    | Reviews & Feedback   | Messaging, Audit                                                                                              |
| `file.scanned`         | Files & Documents    | Audit                                                                                                         |
| `file.uploaded`        | Files & Documents    | Audit                                                                                                         |
| `instalment.due`       | Payments             | Audit                                                                                                         |
| `lesson.completed`     | Learning             | Audit                                                                                                         |
| `media.ready`          | Media & Streaming    | Learning, AI, Audit                                                                                           |
| `message.overdue`      | Messaging            | Audit                                                                                                         |
| `message.sent`         | Messaging            | Notifications, Audit                                                                                          |
| `milestone.reached`    | Health Tracking      | Audit                                                                                                         |
| `notification.failed`  | Notifications        | Audit                                                                                                         |
| `notification.sent`    | Notifications        | Audit                                                                                                         |
| `order.cancelled`      | Orders & Checkout    | Scheduling & Booking, Audit                                                                                   |
| `order.paid`           | Orders & Checkout    | Identity & Access, Scheduling & Booking, Video Streaming, Learning, Notifications, Reports & Analytics, Audit |
| `payment.failed`       | Payments             | Orders & Checkout, Audit                                                                                      |
| `payment.succeeded`    | Payments             | Orders & Checkout, Audit                                                                                      |
| `price.changed`        | Catalogue & Pricing  | Audit                                                                                                         |
| `product.published`    | Catalogue & Pricing  | Audit                                                                                                         |
| `profile.updated`      | Client Profile       | Audit                                                                                                         |
| `recommendation.added` | Consultation         | Audit                                                                                                         |
| `refund.requested`     | Orders & Checkout    | Payments, Audit                                                                                               |
| `refund.succeeded`     | Payments             | Orders & Checkout, Video Streaming, Learning, Notifications, Reports & Analytics, Audit                       |
| `report.approved`      | Consultation         | Messaging, Notifications, Audit                                                                               |
| `report.drafted`       | AI                   | Consultation, Audit                                                                                           |
| `review.submitted`     | Reviews & Feedback   | Audit                                                                                                         |
| `role.changed`         | Identity & Access    | Audit                                                                                                         |
| `safety.flagged`       | Assessment           | Audit                                                                                                         |
| `symptom.reported`     | Health Tracking      | Messaging, Audit                                                                                              |
| `transcript.ready`     | AI                   | Audit                                                                                                         |
| `user.registered`      | Identity & Access    | Client Profile, Assessment, Notifications, Reports & Analytics, Audit                                         |
| `user.signed_in`       | Identity & Access    | Audit                                                                                                         |
| `video.access_granted` | Video Streaming      | Audit                                                                                                         |
| `video.ready`          | Video Streaming      | Audit                                                                                                         |
| `video.uploaded`       | Video Streaming      | Audit                                                                                                         |
| `week.unlocked`        | Learning             | Notifications, Audit                                                                                          |
| `weight.logged`        | Health Tracking      | Audit                                                                                                         |

Envelope fields, versioning and naming rules: [communication](communication.md#events). Payload schemas: [`@ryh/contracts`](../../packages/contracts/src).
