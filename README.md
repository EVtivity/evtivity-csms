<p align="center">
  <img src="assets/evtivity-logo.svg" alt="EVtivity" width="80" height="80" />
</p>

<h1 align="center">EVtivity CSMS</h1>

<p align="center">
  <a href="https://github.com/EVtivity/evtivity-csms/releases/latest"><img src="https://img.shields.io/github/v/release/EVtivity/evtivity-csms?label=Release&color=4ade80" alt="Release" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml"><img src="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FEVtivity%2Fevtivity-csms%2Fbadges%2Fcoverage.json" alt="Coverage" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/blob/main/LICENSE.md"><img src="https://img.shields.io/badge/License-BUSL--1.1-blue.svg" alt="License: BUSL-1.1" /></a>
  <img src="https://img.shields.io/badge/TypeScript-7.x-3178C6.svg" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D26-339933.svg" alt="Node.js" />
  <img src="https://img.shields.io/badge/OCPP-1.6%20%7C%202.0.1%20%7C%202.1-4ade80.svg" alt="OCPP" />
  <img src="https://img.shields.io/badge/OCPI-2.2.1%20%7C%202.3.0-4ade80.svg" alt="OCPI" />
</p>

<p align="center">
  <a href="https://evtivity.com"><img src="https://img.shields.io/badge/Website-evtivity.com-4ade80" alt="Website" /></a>
  <a href="https://discord.gg/kKdJxFRksz"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white" alt="Discord" /></a>
  <a href="https://www.linkedin.com/company/evtivity"><img src="https://img.shields.io/badge/LinkedIn-EVtivity-0A66C2?logo=linkedin&logoColor=white" alt="LinkedIn" /></a>
  <a href="https://x.com/EVtivity"><img src="https://img.shields.io/badge/X-%40EVtivity-000000?logo=x&logoColor=white" alt="X" /></a>
  <a href="https://www.youtube.com/@evtivity"><img src="https://img.shields.io/badge/YouTube-%40evtivity-FF0000?logo=youtube&logoColor=white" alt="YouTube" /></a>
  <a href="https://www.instagram.com/evtivity"><img src="https://img.shields.io/badge/Instagram-evtivity-E4405F?logo=instagram&logoColor=white" alt="Instagram" /></a>
  <a href="https://www.reddit.com/r/EVtivity"><img src="https://img.shields.io/badge/Reddit-r%2FEVtivity-FF4500?logo=reddit&logoColor=white" alt="Reddit" /></a>
</p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.zh.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

EVtivity is an AI-powered EV charging platform. At its core is an OCPP 1.6, 2.0.1 and 2.1 compliant Charging Station Management System (CSMS) for EV charging infrastructure. It handles real-time WebSocket communication with charging stations, OCPI 2.2.1/2.3.0 roaming, ISO 15118 Plug and Charge, a REST API for operators, and two React frontends for operators and drivers.

AI is built into the operator dashboard. The AI assistant answers questions about stations, sessions, revenue, and operations, reads attachments such as a photo of a charger screen, a PDF, or a log, and proposes changes that run only after the operator confirms. The support assist drafts replies to support cases in the driver's language. Both work with Anthropic, OpenAI, Gemini, or DeepSeek, and secrets and personal data are masked before they reach the model.

## Architecture

```mermaid
graph TB
    subgraph Frontends
        CSMS[CSMS]
        Portal[Driver and Guest Charging Portal]
    end

    subgraph Backend Services
        API[REST API]
        OCPP[OCPP Server]
        OCPI[OCPI Server]
        Worker[Worker]
    end

    subgraph Data
        DB[(PostgreSQL)]
        Redis[(Redis)]
    end

    subgraph External
        Stations[Charging Stations]
        Partners[OCPI Partners]
    end

    CSMS -->|REST| API
    Portal -->|REST| API
    API <-->|pub/sub| Redis
    OCPP <-->|pub/sub| Redis
    OCPI <-->|pub/sub| Redis
    Worker --> DB
    Worker --> Redis
    API --> DB
    OCPP --> DB
    OCPI --> DB
    Stations -->|OCPP 1.6/2.0.1/2.1| OCPP
    Partners <-->|OCPI 2.2.1/2.3.0| OCPI
```

## Feature Overview

### AI-Powered Operations

| Feature                  | Description                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AI Assistant             | Ask about stations, sessions, revenue, and operations in plain language. Answers stream, and conversations are kept with search, rename, and delete          |
| Image and File Analysis  | Attach images (such as a photo of a charger screen), PDF, CSV, text, log, and JSON files                                                                     |
| Confirmed Changes        | The assistant reads data through API tools. A change it proposes shows a confirmation card and runs only after the operator confirms                         |
| Automatic Insights       | Root-cause notes for station, session, and authorization problems, for the sites and stations you choose                                                     |
| Support Assist           | Drafts support case replies in the driver's language and internal notes in the operator's, with the sources it read                                          |
| Provider Choice          | Anthropic, OpenAI, Google Gemini, or DeepSeek, set per surface or per user, with an effort level                                                             |
| Redaction and Guardrails | Secrets and personal data are masked in tool results before they reach the model. Settings, secrets, users, payments, and station security stay out of reach |
| Five Languages           | Answers in the operator's language: English, German, Spanish, Simplified Chinese, and Traditional Chinese                                                    |
| Limits and Audit         | Rate limits per user and per site, a daily token budget per user, and audit entries for changes made through the assistant                                   |

### OCPP Compliance

| Feature             | Description                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol Support    | OCPP 1.6, 2.0.1 and 2.1 with simultaneous multi-version operation                                                                                                         |
| Security Profiles   | SP0 through SP3, including mTLS client certificate authentication                                                                                                         |
| Remote Control      | Start/stop sessions, reset, unlock connector, set charging profile                                                                                                        |
| Local Authorization | Per-station authorization lists with operator-managed push sync                                                                                                           |
| Reservations        | EVSE-level reservation with expiry monitoring and driver notification                                                                                                     |
| Station Messages    | Eight state-specific templates (available, occupied, reserved, charging, suspended, discharging, faulted, unavailable) rendered to station displays via SetDisplayMessage |
| Plug and Charge     | ISO 15118 PKI with Hubject OPCP and manual certificate provider support                                                                                                   |

### Station Management

| Feature               | Description                                                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Multi-site Hierarchy  | Sites, stations, EVSEs, and connectors with per-operator site access control                                                                                                                                               |
| Real-time Monitoring  | Live connector status, session activity, and meter values via server-sent events                                                                                                                                           |
| Station Images        | Upload, tag, and publish images per station with driver-visible flag                                                                                                                                                       |
| Firmware Management   | Network-wide firmware campaigns with per-station scheduling and status tracking                                                                                                                                            |
| Configuration         | Configuration templates with station drift detection and bulk apply                                                                                                                                                        |
| Station Metrics       | NEVI uptime compliance, ChargeX KPIs, utilization rate, and fault rate reporting                                                                                                                                           |
| Popular Times         | Session frequency heatmap by day and hour per station                                                                                                                                                                      |
| Remote Diagnostics    | Trigger status notifications, retrieve diagnostics, clear fault states                                                                                                                                                     |
| Per-site Maintenance  | Schedule one-off or immediate maintenance windows that take stations offline, cancel overlapping reservations, optionally stop active sessions with driver notification, and surface a Maintenance badge on the sites list |
| Site Layout           | A 3D and 2D representation of each site (parking lot, office or retail, curbside, depot, or custom) with live station status, and a replay of any day of the last 90 days                                                  |
| Cellular Connectivity | SIM status, data sessions, and SIM alerts from Hologram or 1NCE, the modem signal grade, the likely cause of each disconnect, and a cellular network reset                                                                 |
| SIM Inventory         | One record per SIM with CSV import and export, attachments to stations, and attachment history                                                                                                                             |
| Data Plans            | Wi-Fi or wired and cellular sets of OCPP settings per station or site, with WebSocket compression, to keep cellular data use low                                                                                           |

### Smart Charging

| Feature              | Description                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Load Management      | Site-level power budget with equal-share and priority-based allocation                                                                                                                           |
| Charging Profiles    | OCPP charging profile delivery with composite schedule support                                                                                                                                   |
| Route-Aware Charging | Plans each fleet vehicle at a Depot site by its departure time and needed energy, inside panel, circuit, and phase limits, cheapest hours first, with a Fleet Readiness view and at-risk notices |
| Bus Depot Interface  | VDV 463 1.1.0 WebSocket interface for bus depot management systems and ITCS: charging requests in, live charging information and the predicted state of charge out                               |
| Idle Detection       | Multi-signal idle detection (chargingState, power meter, status) with grace period                                                                                                               |
| V2G                  | Vehicle-to-grid discharging state tracking via OCPP 2.1 chargingState                                                                                                                            |

### Billing and Payments

| Feature                   | Description                                                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tariff Engine             | Flat, time-of-day, day-of-week, seasonal, holiday, and energy-threshold tariffs                                                                      |
| Pricing Assignment        | Tariff group assignment at driver, fleet, station, and site levels with priority resolution                                                          |
| Split Billing             | Per-segment cost tracking when tariff changes mid-session                                                                                            |
| Idle and Reservation Fees | Per-minute idle fee with grace period and per-minute reservation fee                                                                                 |
| Multi-currency            | 10 currencies with Intl.NumberFormat formatting                                                                                                      |
| Payment Processing        | Stripe and Adyen pre-authorization, capture, partial and full refunds                                                                                |
| Guest Charging            | Card-on-file payment for unauthenticated drivers via QR code                                                                                         |
| Payment Terminals         | Card readers at the charger, driven through the terminal provider cloud. Simulated and ID TECH providers. ID TECH is not yet available in production |
| Invoicing                 | Session receipts, monthly statements, and revenue reconciliation                                                                                     |
| Invoice Payment Details   | Bank details, a payment reference, and an EPC QR code on EUR invoices                                                                                |

### Roaming

| Feature                | Description                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------- |
| OCPI 2.2.1 / 2.3.0     | CPO and eMSP roles with dual-version support                                       |
| Partner Management     | Credential exchange, endpoint registration, and connection status monitoring       |
| Location Publishing    | Per-site publish control with partner-level visibility settings                    |
| Partner Role Approval  | A new OCPI partner gets no role until the operator approves one                    |
| CDR Generation         | Automatic charge detail record creation and push to eMSP partners                  |
| Token Authorization    | Real-time and offline authorization of external driver tokens                      |
| Remote Commands        | CPO commands receiver (START_SESSION, STOP_SESSION, RESERVE_NOW, UNLOCK_CONNECTOR) |
| Roaming Station Search | Driver portal browse and search of partner network stations                        |

### Driver Experience

| Feature               | Description                                                                       |
| --------------------- | --------------------------------------------------------------------------------- |
| Driver Portal         | Mobile-first web portal with QR code scanning, session management, and history    |
| Nearby Station Search | Location-aware station search with map view and real-time availability            |
| Guest Charging        | No-account charging flow with Stripe payment at the station                       |
| Activity Dashboard    | Monthly charging summary with energy, cost, and estimated miles by vehicle        |
| Monthly Statements    | Itemized session statements available per calendar month                          |
| Favorites             | Save and quick-access frequently used stations                                    |
| Fleet Management      | Fleet grouping with fleet-specific pricing and driver token assignment            |
| Vehicle Management    | Vehicle profiles for energy-to-miles estimation based on real-world efficiency    |
| RFID Self-service     | Drivers add and manage their own RFID cards from the portal                       |
| Avatars               | Drivers and operators build a generated avatar or upload a photo                  |
| In-app Notifications  | Real-time notification bell with history drawer and per-channel preferences       |
| Support Cases         | Support tickets with session linking, refund actions, and S3 file attachments     |
| Notifications         | Email and SMS for session events, payment status, reservations, and support cases |

### Sustainability

| Feature               | Description                                                                       |
| --------------------- | --------------------------------------------------------------------------------- |
| Carbon Tracking       | CO2 avoided per session computed from EPA eGRID and Ember regional grid intensity |
| Site Carbon Regions   | Assign a carbon intensity region to each site from 60 pre-loaded regional factors |
| Dashboard Integration | CO2 avoided stat card on the operator dashboard with day-over-day trend           |
| Session Display       | CO2 column in sessions table and detail pages for both operator and driver views  |
| Sustainability Report | Monthly trend chart, site breakdown table, trees equivalent, and CSV export       |
| Portal Integration    | Carbon impact on session receipts, monthly statements, and activity page          |

### Security and Access

| Feature             | Description                                                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication      | JWT-based auth with role-based access control for operators and drivers                                                                |
| SAML SSO            | SAML 2.0 single sign-on with configurable IdP, auto-provisioning, attribute mapping                                                    |
| API Keys            | Long-lived API keys for programmatic access, inheriting the creator's site access                                                      |
| Multi-factor Auth   | TOTP authenticator app, email code, and SMS code options, recovery codes, and required MFA for all operators, chosen roles, or drivers |
| Passkeys            | Passkeys and FIDO2 security keys as a second factor, with optional sign-in without a password                                          |
| Password Policy     | One password policy for operators and drivers, with separate session lifetimes                                                         |
| Security Notices    | An email or SMS notice when a sign-in factor, phone number, or email changes, or an API key is created                                 |
| Site Access Control | Per-operator site assignment with default-deny enforcement                                                                             |
| Email Verification  | Account verification on driver self-registration before portal access is granted                                                       |
| Bot Protection      | Google reCAPTCHA v3 on operator and driver login                                                                                       |
| Audit Logs          | Access log of operator actions for compliance and security review                                                                      |

### Reporting and Analytics

| Feature                | Description                                                                    |
| ---------------------- | ------------------------------------------------------------------------------ |
| Dashboards             | Real-time revenue, energy, session count, and connector status charts          |
| Customizable Dashboard | Each user arranges and hides the live dashboard charts                         |
| Reports                | 9 report types including energy consumption, revenue, utilization, and faults  |
| NEVI Compliance        | Station uptime tracking and excluded downtime management per NEVI requirements |
| Scheduled Delivery     | Automated report delivery by email or FTP on configurable schedules            |

### Notifications and Messaging

| Feature              | Description                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------- |
| Event-driven Alerts  | 41 configurable OCPP event types with per-event recipient, channel, and template              |
| Driver Notifications | Session, payment, reservation, and support case notifications per driver                      |
| Channels             | Email (SMTP), SMS (Twilio), webhook, and in-app delivery                                      |
| Signed Webhooks      | Outbound webhooks carry an `X-EVtivity-Signature` header made with a generated signing secret |
| Template Editor      | WYSIWYG email editor with drag-and-drop variable insertion and live preview                   |
| Email Layout         | Configurable HTML wrapper template applied to all outgoing emails                             |
| Notification History | Delivery log with email preview and SMS/push inline expand                                    |

### Deployment and Operations

| Feature             | Description                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Deployment Options  | Docker Compose, Kubernetes Helm chart (Istio/Envoy Gateway), and AWS CDK (ECS)                                                                                           |
| Horizontal Scaling  | Stateless services with Redis-backed OCPP connection registry across pods                                                                                                |
| Auto-scaling        | Kubernetes HPA for API and OCPP with WebSocket-aware scale-down stabilization                                                                                            |
| Rate Limiting       | Configurable global and per-endpoint rate limiting with separate auth rate limits                                                                                        |
| Observability       | Prometheus metrics, Grafana dashboards, Loki log aggregation                                                                                                             |
| File Storage        | Amazon S3 or an S3-compatible provider such as MinIO or Wasabi                                                                                                           |
| Data Retention      | Retention of logs, meter values, audit history, and AI data set in the dashboard                                                                                         |
| System Information  | Version and settings of every process, with search and a section filter                                                                                                  |
| Conformance Testing | Built-in OCTT conformance test runner for CSMS SUT (OCPP 2.1, 2.0.1 and 1.6) and Charging Station SUT (OCPP 2.1 and 1.6) with dashboard reporting and per-module results |
| Multi-language UI   | 5 languages: English, German, Spanish, Simplified and Traditional Chinese                                                                                                |
| Responsive Filters  | Filter controls collapse into dropdown on tablet and mobile for all list pages                                                                                           |
| Server-down Page    | Friendly error page with retry when API is unreachable, on both CSMS and Portal                                                                                          |
| Release Management  | Stable, alpha and beta channels. Each stable release bumps the Helm chart and AWS CDK app to its version                                                                 |

## Deployment

Before upgrading across a minor version, read [Upgrading to a New Minor Version](#upgrading-to-a-new-minor-version).

| Option                | Use it for                                           | Source                                                                        | Guide                                                                      |
| --------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Docker Compose        | Local development and single-host installs           | `docker-compose.yml` in this repository                                       | [Docker Compose](https://www.evtivity.com/docs/deployment/docker-compose/) |
| Kubernetes Helm chart | Production on Kubernetes (Istio or Envoy Gateway)    | [EVtivity/evtivity-csms-helm](https://github.com/EVtivity/evtivity-csms-helm) | [Helm chart](https://www.evtivity.com/docs/deployment/helm-chart/)         |
| AWS CDK               | Production on AWS (ECS Fargate, Aurora, ElastiCache) | [EVtivity/evtivity-csms-cdk](https://github.com/EVtivity/evtivity-csms-cdk)   | [AWS](https://www.evtivity.com/docs/deployment/aws/)                       |

The Helm chart and the AWS CDK app track stable releases only. See [Helm chart and AWS CDK versions](#helm-chart-and-aws-cdk-versions).

### Run locally with Docker

Docker is the only requirement:

```bash
git clone https://github.com/evtivity/evtivity-csms.git && cd evtivity-csms && docker compose up
```

Requires Docker Engine 26 or later (Docker Desktop 4.29 or later). No `.env` is needed. On the first start the `secrets-setup` service stores the JWT secret, settings encryption key and the Redis and database passwords in the stack's `secrets` volume: the values set in `.env`, else random ones. Every later start reuses them, so deleting `.env` changes nothing. While a value is set in `.env`, it wins over the stored one; the settings key in `.env` must equal the stored key, since it encrypts the stored credentials. `POSTGRES_PASSWORD` in `.env` counts only for a new database, and a database made by an earlier version keeps its password. `docker compose down -v` removes the secrets together with the database. Sign in at http://localhost:7100 as `admin@evtivity.local` with `admin123`. Without `BIND_IP` the CSMS, portal, API, OCPP and OCPI ports listen on 127.0.0.1 only. To let stations, phones or other computers on your network connect, set `BIND_IP=0.0.0.0` in `.env` and run `docker compose up -d` again.

To run services on the host (`npm run dev:*`) next to a stack started without `.env`, run `./scripts/compose-secrets-env.sh`: it writes the stored settings key, Redis admin password and database password into `.env` without printing them.

To open the database with psql, pgAdmin or another tool, use `localhost:5433`, user and database `evtivity`, and the password that `./scripts/compose-secrets-env.sh --show-database-password` prints. To change it, also on an installation that still has the earlier fixed password, run `./scripts/compose-secrets-env.sh --new-database-password` (random) or `--own-database-password` (you type it). The data stays, and the services restart with the new password.

`./scripts/docker-build.sh` is the guided alternative: it creates `.env` with random secrets, asks for the profiles and bind address, builds the images and starts the stack. With the default answers the CSMS answers on http://localhost:7100 and on your LAN IP. To load the demo data, set `SEED_DEMO=true` in `.env` and run `./scripts/docker-seed.sh`. To run a second stack on the same machine, set `COMPOSE_PROJECT_NAME` and free host ports in `.env` (see `.env.example`). Full steps: [Quick Start](https://www.evtivity.com/docs/getting-started/quick-start/).

### Database storage

A large network or the simulator in chaos mode (`CSS_MODE=chaos`) needs large database storage. Every OCPP message, heartbeats included, is a row in `ocpp_message_logs`, and every meter reading is a row in `meter_values`. With about 2000 simulated stations always connected, the database reached 90 GB: `ocpp_message_logs` was 57 GB (about 100 million rows at 30-day retention) and `meter_values` was 32 GB (about 61 million rows). The daily retention job deletes older rows. Lower `logs.ocppMessage.retentionDays` (default 30) and `logs.meterValues.retentionDays` (default 90), or lower `CSS_STATION_LIMIT`, to keep the database smaller. [Data Retention](https://www.evtivity.com/docs/configuration/data-retention/) lists every retention setting and where to change it.

### Service endpoints

With the Helm chart, each service is exposed on its own subdomain via Gateway API:

| Service            | URL                                | Public Port | Internal Port |
| ------------------ | ---------------------------------- | ----------- | ------------- |
| CSMS dashboard     | https://csms.your-domain.com       | 443         | 80            |
| Driver portal      | https://portal.your-domain.com     | 443         | 80            |
| REST API           | https://api.your-domain.com        | 443         | 3001          |
| OCPP WebSocket     | wss://ocpp.your-domain.com         | 443         | 8080          |
| OCPP WebSocket TLS | wss://\<load-balancer-ip\>         | 8443        | 8443          |
| OCPI server        | https://ocpi.your-domain.com       | 443         | 3002          |
| Grafana            | https://grafana.your-domain.com    | 443         | 3000          |
| Prometheus         | https://prometheus.your-domain.com | 443         | 9090          |
| API Docs           | https://api.your-domain.com/docs   | 443         | 3001          |

All hostnames share a single load balancer IP. DNS records for each hostname must point to that IP. OCPP TLS (port 8443) is provisioned as a separate `LoadBalancer` service for direct station connections using Security Profile 3 (mTLS).

## Skills

[EVtivity Agent Skills](https://github.com/EVtivity/evtivity-skills) teach your AI coding agent to work with EVtivity. They follow the open [Agent Skills](https://agentskills.io) standard, so the same skills work in Claude Code, Codex, GitHub Copilot, Gemini CLI, Cursor and other agents.

| Skill                       | Helps you                                                                 |
| --------------------------- | ------------------------------------------------------------------------- |
| `evtivity-getting-started`  | Install and run EVtivity locally with Docker and sign in                  |
| `evtivity-deployment`       | Deploy and upgrade with Docker Compose, Helm or AWS CDK                   |
| `evtivity-configuration`    | Set environment variables, secrets, auth, database and station security   |
| `evtivity-csms`             | Operate the dashboard: sites, stations, sessions, drivers, users, reports |
| `evtivity-billing`          | Set prices, connect Stripe or Adyen, refund, invoice and bill fleets      |
| `evtivity-energy`           | Limit and share site power, charging profiles and fleet departures        |
| `evtivity-local-controller` | Run a site gateway that keeps stations charging during an outage          |
| `evtivity-portal`           | Use the driver portal: find a station, charge, pay, manage cards          |
| `evtivity-mobile-app`       | Build, brand and release the driver mobile app                            |
| `evtivity-integrations`     | Connect webhooks, AI agents (MCP server) and SIM providers                |
| `evtivity-api`              | Call the REST API: API keys, error codes, OCPP command routes             |
| `evtivity-simulator`        | Run simulated OCPP 1.6, 2.0.1 and 2.1 stations and charging sessions      |
| `evtivity-conformance`      | Send OCPP commands, read message logs and run OCTT conformance tests      |
| `evtivity-troubleshoot`     | Find and fix a failing service, station connection or sign-in             |
| `evtivity-report-issue`     | Collect the version and redacted logs and draft a GitHub issue            |

Install them for any agent:

```bash
npx skills add EVtivity/evtivity-skills
```

Skill releases use the same tags as EVtivity. Install the tag that matches your deployment. Pull requests and discussions for new skills are welcome.

## Releases

Versions follow [Semantic Versioning](https://semver.org): `vMAJOR.MINOR.PATCH`. Every release is a git tag and a GitHub release with notes.

### Channels

| Channel | Tag example       | Purpose                                                      | GitHub release |
| ------- | ----------------- | ------------------------------------------------------------ | -------------- |
| Stable  | `v0.1.38`         | Production release                                           | Latest         |
| Beta    | `v0.1.38-beta.2`  | Feature-complete preview of the next stable release          | Pre-release    |
| Alpha   | `v0.1.39-alpha.1` | Early preview while the version's features are still in work | Pre-release    |

Prereleases rank below the stable version they lead to (`v0.1.38-beta.2` comes before `v0.1.38`). Run only stable releases in production.

Once a version's betas start, it is feature-frozen: later betas carry only fixes, and new features go to the next version. The stable release is cut from the same code as the last beta.

### Container images

Images are published to `ghcr.io/evtivity/evtivity-csms/<service>` for `linux/amd64` and `linux/arm64`.

- Every release has an exact, immutable tag: `0.1.38`, `0.1.38-beta.2`.
- Stable releases also move `0.1`, `0`, `latest` and `stable`.
- Prereleases move the alias of their channel only: `beta` or `alpha`.

Aliases always point to the newest image of their channel, and a deployment picks up a new one only when it pulls the image again. Pin an exact tag in production.

### Helm chart and AWS CDK versions

The [Helm chart](https://github.com/EVtivity/evtivity-csms-helm) and the [AWS CDK app](https://github.com/EVtivity/evtivity-csms-cdk) follow stable releases only. Each stable release bumps them to its version. To try a prerelease, set the image tag yourself, for example `image.tag=0.1.38-beta.2`.

### Release notes and upgrades

- Every release note starts with a **Breaking changes** section: what changed, who is affected, and the action to take. It says "None." when there are none.
- **Upgrade notes** give the steps for the upgrade, such as webhook moves, renamed settings, or chart values that changed.
- Database changes that old and new versions must share during a rolling upgrade ship in two steps: one release adds the new structure while keeping the old one, and a later release removes the old one. When a release note says so, upgrade through each stable version in order instead of skipping one.
- The dashboard shows an update notice when a newer stable release is available. Prereleases never trigger it.

### Upgrading to a New Minor Version

> [!IMPORTANT]
> Each new minor version upgrades directly from any release of the minor version just before it. For example, you can upgrade any 0.2.x release straight to 0.3.0. If you run an older version, such as 0.1.x, upgrade to any 0.2.x release first, then to 0.3.0.

## License

Copyright (c) 2025-2027 EVtivity. All rights reserved.

You may download and run the software for your own operations. You may not copy, redistribute, reverse engineer, or offer the software as a hosted or SaaS product. You may not sell or charge others for access to the software.

See [LICENSE.md](LICENSE.md) for full terms. For licensing inquiries, contact evtivity@gmail.com.
