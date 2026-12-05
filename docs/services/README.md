<!-- Generated from tools/generators/service/services.json — run `pnpm gen:service --docs-only`. -->

# Service catalogue

19 microservices. Each owns its data and is built, deployed and scaled on its own. Click a service for its endpoints, events and configuration.

| Service                                                         | Port | Gateway prefix      | Phase | Health data | Endpoints |
| --------------------------------------------------------------- | ---- | ------------------- | ----- | ----------- | --------- |
| [Identity & Access](../../apps/identity-service/README.md)      | 3001 | `/v1/auth`          | 0     | —           | 22        |
| [Client Profile](../../apps/client-profile-service/README.md)   | 3002 | `/v1/profiles`      | 1     | Yes         | 11        |
| [Assessment](../../apps/assessment-service/README.md)           | 3003 | `/v1/assessments`   | 1     | Yes         | 10        |
| [Catalogue & Pricing](../../apps/catalogue-service/README.md)   | 3004 | `/v1/catalogue`     | 1     | —           | 10        |
| [Orders & Checkout](../../apps/orders-service/README.md)        | 3005 | `/v1/orders`        | 1     | —           | 10        |
| [Payments](../../apps/payments-service/README.md)               | 3006 | `/v1/payments`      | 1     | —           | 9         |
| [Scheduling & Booking](../../apps/scheduling-service/README.md) | 3007 | `/v1/scheduling`    | 1     | —           | 13        |
| [Consultation](../../apps/consultation-service/README.md)       | 3008 | `/v1/consultations` | 1     | Yes         | 14        |
| [Video Streaming](../../apps/video-service/README.md)           | 3009 | `/v1/video`         | 1     | —           | 18        |
| [Media & Streaming](../../apps/media-service/README.md)         | 3010 | `/v1/media`         | 2     | —           | 8         |
| [Learning](../../apps/learning-service/README.md)               | 3011 | `/v1/learning`      | 2     | —           | 19        |
| [Health Tracking](../../apps/health-tracking-service/README.md) | 3012 | `/v1/tracking`      | 3     | Yes         | 10        |
| [AI](../../apps/ai-service/README.md)                           | 3013 | `/v1/ai`            | 1     | Yes         | 7         |
| [Messaging](../../apps/messaging-service/README.md)             | 3014 | `/v1/messages`      | 2     | Yes         | 8         |
| [Notifications](../../apps/notifications-service/README.md)     | 3015 | `/v1/notifications` | 0     | —           | 10        |
| [Files & Documents](../../apps/files-service/README.md)         | 3016 | `/v1/files`         | 0     | —           | 7         |
| [Reviews & Feedback](../../apps/reviews-service/README.md)      | 3017 | `/v1/reviews`       | 2     | —           | 6         |
| [Reports & Analytics](../../apps/analytics-service/README.md)   | 3018 | `/v1/analytics`     | 3     | —           | 6         |
| [Audit](../../apps/audit-service/README.md)                     | 3019 | `/v1/audit`         | 0     | Yes         | 6         |

See [architecture overview](../architecture/overview.md) for how they talk to each other.
