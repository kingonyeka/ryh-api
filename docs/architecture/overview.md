# Architecture overview

Reclaim Your Health runs as **19 separate microservices** behind a Kong API gateway. Each service owns one business capability and its own PostgreSQL database, ships as its own container, and is deployed, scaled and rolled back on its own. Services call each other over HTTP only when they need an answer now; everything else travels as events over RabbitMQ through a transactional outbox.

## 1. System context

Who uses the platform and which outside systems it depends on.

```mermaid
flowchart LR
    patient(["Patient<br/>web and mobile browser"])
    staff(["Staff<br/>physicians, editors, finance, support, admins"])
    ryh["Reclaim Your Health platform"]
    pay["Payments<br/>Stripe · PayPal · Paystack"]
    video["Video Streaming<br/>Vimeo"]
    ai["AI<br/>AssemblyAI · OpenAI"]
    media["Lesson video<br/>Mux"]
    msg["Email and SMS<br/>Resend · Twilio"]
    ads["Ad platforms<br/>Meta · Google · TikTok"]

    patient -- "assessment, booking, calls,<br/>reports, learning, tracking" --> ryh
    staff -- "schedule, report approval,<br/>courses, finance, team" --> ryh
    ryh -- "charges, refunds, webhooks" --> pay
    ryh -- "uploads, previews, streaming" --> video
    ryh -- "transcripts, report drafts" --> ai
    ryh -- "uploads, signed playback" --> media
    ryh -- "notifications (no health data)" --> msg
    ryh -- "purchase conversions only" --> ads
```

## 2. Services and how they connect

Services are grouped by domain. Solid arrows are synchronous HTTP calls (the few that need an immediate answer); every service also publishes and consumes events on the bus, shown in the [event map](events.md).

```mermaid
flowchart TB
    clients["Client web app · Admin console"]
    cf["Cloudflare<br/>DNS · CDN · WAF · DDoS"]
    kong["Kong API gateway<br/>/v1/&lt;prefix&gt; routing · rate limits · request IDs · CORS"]

    subgraph access["Access and records"]
        identity["Identity & Access<br/>:3001"]
        profile["Client Profile<br/>:3002"]
        audit["Audit<br/>:3019"]
    end
    subgraph clinical["Clinical"]
        assessment["Assessment<br/>:3003"]
        scheduling["Scheduling & Booking<br/>:3007"]
        consultation["Consultation<br/>:3008"]
        aiSvc["AI (internal)<br/>:3013"]
        tracking["Health Tracking<br/>:3012"]
    end
    subgraph commerce["Commerce"]
        catalogue["Catalogue & Pricing<br/>:3004"]
        orders["Orders & Checkout<br/>:3005"]
        payments["Payments<br/>:3006"]
    end
    subgraph learn["Learning & Video"]
        learning["Learning<br/>:3011"]
        videoSvc["Video Streaming<br/>:3009"]
        mediaSvc["Media & Streaming<br/>:3010"]
        reviews["Reviews & Feedback<br/>:3017"]
    end
    subgraph comms["Communication and insight"]
        messaging["Messaging<br/>:3014"]
        notifications["Notifications<br/>:3015"]
        files["Files & Documents<br/>:3016"]
        analytics["Reports & Analytics<br/>:3018"]
    end

    bus[("RabbitMQ event bus<br/>outbox → exchange → inbox")]

    clients --> cf --> kong
    kong --> access & clinical & commerce & learn & comms

    orders -- "find or create patient" --> identity
    orders -- "create payment" --> payments
    orders -- "prices, promo codes" --> catalogue
    assessment -- "consultation types" --> catalogue
    mediaSvc -- "entitlement check" --> learning
    consultation -- "render report PDF" --> files
    orders -- "render receipt PDF" --> files
    learning -- "render certificate PDF" --> files

    access & clinical & commerce & learn & comms <-.-> bus
```

Every service verifies access tokens itself against Identity's public keys (JWKS, cached), so Identity is not on the hot path of every request.

## 3. Inside one service

Every service has the same shape, so moving between them is easy.

```mermaid
flowchart LR
    req["HTTP request"] --> mw["helmet · versioning ·<br/>request ID · logging"]
    mw --> guard["AuthGuard<br/>(deny by default)"]
    guard --> idem["Idempotency<br/>interceptor"]
    idem --> pipe["ValidationPipe<br/>(DTOs, whitelist)"]
    pipe --> ctrl["Controller<br/>(HTTP only)"]
    ctrl --> app["Application service<br/>(use case, transaction)"]
    app --> dom["Domain<br/>(rules, state machines)"]
    app --> repo["Repository"]
    repo --> db[("Own PostgreSQL")]
    app --> outbox[("Outbox table<br/>same transaction")]
    outbox --> relay["Outbox relay"] --> bus[("RabbitMQ")]
    bus --> consumer["Consumer<br/>(inbox: once per event)"] --> app
    ctrl -. "errors" .-> filter["ProblemDetailsFilter<br/>(RFC 9457)"]
```

## 4. Request lifecycle

A write that changes state in one service and triggers work in another.

```mermaid
sequenceDiagram
    autonumber
    actor U as Client
    participant GW as Kong
    participant A as Service A
    participant DBA as A's database
    participant MQ as RabbitMQ
    participant B as Service B
    participant DBB as B's database
    U->>GW: POST /v1/a/things (Bearer token, Idempotency-Key)
    GW->>GW: rate limit, add x-request-id
    GW->>A: forward
    A->>A: verify token (JWKS), check permission, check Idempotency-Key
    A->>DBA: BEGIN · write change · write outbox event · COMMIT
    A-->>U: 201 (stored for replay under the Idempotency-Key)
    A->>MQ: relay publishes the event (at least once)
    MQ->>B: deliver
    B->>DBB: BEGIN · insert inbox(eventId) · apply · COMMIT
    Note over B,DBB: a redelivered event finds its inbox row and is skipped
```

## 5. Deployment

```mermaid
flowchart TB
    gh["GitHub Actions<br/>CI · CD · Terraform"]
    reg["DigitalOcean Container Registry<br/>signed images (git SHA)"]
    subgraph vpc["DigitalOcean VPC (private network)"]
        subgraph doks["Kubernetes (DOKS) · autoscaling nodes across zones"]
            argo["Argo CD"]
            ingress["Ingress → Kong"]
            subgraph ns["namespace per environment"]
                pods["19 service deployments<br/>2–8 replicas each · HPA · PDB<br/>network policies · non-root"]
            end
            mq["RabbitMQ (quorum queues)"]
            eso["External Secrets Operator"]
            mon["Prometheus · Grafana · Loki · Tempo"]
        end
        pg[("Managed PostgreSQL 16<br/>one database + login per service<br/>primary + standby in production")]
        cache[("Managed Valkey (Redis)")]
    end
    spaces[("Spaces object storage<br/>private, versioned")]
    secrets["Secret manager"]
    cf["Cloudflare"]

    gh -- "push images" --> reg
    gh -- "commit image tags" --> argo
    argo -- "sync" --> ns
    reg --> pods
    cf --> ingress --> pods
    pods --> pg & cache & spaces & mq
    eso --> secrets
    eso -- "Kubernetes secrets" --> pods
    pods --> mon
```

| Environment | Where                                                  | Data             | Promotion                       |
| ----------- | ------------------------------------------------------ | ---------------- | ------------------------------- |
| Local       | Docker Compose                                         | Seeded fake data | —                               |
| dev         | Namespace in the staging cluster                       | Fake data        | Automatic on merge              |
| staging     | Staging cluster, production shape, smaller             | Fake data only   | Automatic after dev smoke tests |
| production  | Production cluster, HA control plane, Postgres standby | Real client data | Two approvals                   |

## 6. Key qualities

| Quality                     | How it is achieved                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Availability (99.9% target) | ≥2 replicas per service across zones, rolling updates with no capacity drop, Postgres standby with failover, PDBs     |
| Consistency across services | Outbox + inbox, sagas with compensating steps, unique constraints on natural keys                                     |
| Safety under retries        | Idempotency-Key on writes, provider idempotency keys, event IDs deduplicated ([idempotency](idempotency.md))          |
| Security                    | Deny-by-default auth in every service, mTLS, network policies, encryption, redaction, audit ([security](security.md)) |
| Observability               | Structured logs with correlation IDs, RED metrics, traces from gateway to database                                    |
| Changeability               | One generator and one chart for all services; contracts and docs generated from one manifest                          |
