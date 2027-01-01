# Capacity & Sizing Guide (Hostinger KVM 2 — 2 vCPU, 8 GB RAM)

This guide summarizes what the planned single-VPS production stack (`infra/docker-compose.prod.yml`) holds on a **2 vCPU / 8 GB RAM NVMe VPS** (Hostinger KVM 2), measured against a deterministic two-year synthetic dataset of three active lotéricas, what runs out first, when to upgrade, and how to repeat every check.

> **Important measurement boundaries:**
> 1. All latency, throughput, backup, restore, and deploy timings below were measured locally in Docker Desktop on a 16 GB Apple Silicon Mac with `infra/docker-compose.capacity.yml` enforcing per-container CPU caps (`postgres: 0.85`, `api: 0.85`, `web: 0.20`, `caddy: 0.10` = 2.00 vCPUs total) and the production memory limits (`5.75 GiB` total across 4 containers). Fixed per-container CPU caps are **stricter** than a real 2-vCPU Linux VPS where a single bursty service can use idle cycles on the second core, so CPU-bound p95 latencies here are a pessimistic upper bound and partly reflect CFS quota throttling.
> 2. Exact performance on the real Linux VPS depends on host CPU generation, NVMe fsync latency, and WAN/TLS RTT — see [What only the real VPS can prove](#what-only-the-real-vps-can-prove).
> 3. The disposable local load-test env file (`~/.loto-lanes/capacity/demo.env`) raises login throttling (`SERVER_LOGIN_REQUESTS_PER_MINUTE=300`, `SERVER_LOGIN_CLIENT_FAILURE_LIMIT=20`, `SERVER_LOGIN_ACCOUNT_FAILURE_LIMIT=50`) solely so concurrent loopback benchmark workers sharing one IP are not rate-limited. Production defaults in `infra/.env.production.example` are unchanged.

---

## Executive Summary

- **How many shops KVM 2 holds (on measured evidence):** **1 to 3 lotéricas** (up to 12 cashboxes, 45 employees, 6,000 clients, ~150 transactions/shop/day over 2 years) are directly proven on this dataset for normal daily operations and staggered manager reporting.
  - **4+ shops were not directly generated or measured.** Under an aggressive 10-simultaneous-caller stress benchmark on 3 shops, 79 of 90 endpoints met the 10-user p95 targets (0 errors), while 11 endpoints missed under the fixed `0.85`/`0.85` vCPU container caps (notably `GET /report/management-overview` at `8.80 s` p95 when 10 managers hit it simultaneously). Revisit sizing before onboarding a 4th shop (and per Milestone 9's hosting decision, revisit when shop #2 joins and move PostgreSQL to a managed service before the pilot shop leaves Access).
- **What runs out first:** **CPU** (PostgreSQL + API vCPUs under simultaneous heavy reports or simultaneous logins), **not RAM** and **not disk**.
  - During a **300-second (5-minute) mixed read + write + Caddy HTTPS steady run** across all 3 shops (`10,611` requests: `7,354` API reads, `1,025` API writes including `825` financial transactions totaling R$ 36,000.00 + `200` new clients, and `2,232` HTTPS requests through Caddy cycling evenly across anonymous `/entrar` SSR to Next.js (~1/3) and `/health/live` + `/health/ready` routed directly by Caddy to `api:8080` (~2/3); `0` errors; exact DB totals verified):
    - **RAM across all 4 containers:** settled at **`923.8 MiB`** (peak **`962.4 MiB`** out of 8 GB host RAM, ~11.8%): `postgres` `356.5 MiB` (peak `431.7 MiB`), `api` `330.2 MiB` (peak `364.5 MiB`), `web` `222.2 MiB` (peak `230.4 MiB`), `caddy` `14.9 MiB`.
    - **Signed-in Web SSR + `/bff/*` follow-up (45 s, 6 concurrent signed-in Admin/Member sessions across all 3 shops through Caddy HTTPS):** `599` requests (`300` SSR + `299` `/bff/*`, `0` errors); `web` RAM peaked at **`216.8 MiB`** (`14.1%` of `1.5 GiB` limit) and saturated its fixed `0.20` vCPU cap (`19.3–20.2%`); `caddy` peaked at **`14.8 MiB`** / `2.3%` CPU (details below).
    - **PostgreSQL connections:** median **`14`**, peak **`19`** out of `max_connections=60` (API pool cap `40`).
    - **Database disk:** **`268.5 MiB` → `267.7 MiB`** (autovacuum kept table size flat across 825 new transactions and 200 new clients).
    - **CPU:** `postgres` median **`84.7%`** (max `92.8%` of its 0.85 vCPU cap), `api` median **`32.7%`** (max `89.3%` of its 0.85 vCPU cap), `web` median **`2.1%`** (max `16.6%` of 0.20 vCPU), `caddy` median **`0.5%`** (max `2.4%` of 0.10 vCPU). Note: `postgres` and `api` ceiling out at ~85–93% partly because of the fixed per-container CPU caps in `docker-compose.capacity.yml`.
- **Disk per shop per year:**
  - **PostgreSQL data + indexes:** **~44–48 MB / shop / year** (measured: **265–268 MB** after `ANALYZE` for 3 shops × 2 years).
  - **Encrypted off-host backup (`.sql.gz.enc`):** **~6.5–6.8 MB / shop / year** (measured: **40.9 MB** / `39.0 MiB` for 3 shops × 2 years, ~6.7× compression).
  - **Operational disk budget on VPS** (DB + WAL + 30 days of local encrypted backups + rotating container logs capped at 40 MB/service): **< 3 GB** for 3 shops over 2 years, leaving >95% of a 100 GB KVM 2 NVMe volume free.
- **Backup, restore, deploy & rollback at 2-year (3-shop) size:**
  - **Encrypted backup (`backup-db.sh`):** **9.0 s** (`40.9 MB` encrypted dump).
  - **Clean single-transaction restore (`restore-db.sh`):** **10.4 s** (`297,406` transactions verified).
  - **Deploy with real 4-index migration (`deploy.sh`):** **36.4 s** total; **~35.5 s shop stop window** (measured externally via Caddy `/health/ready`).
  - **Full rollback (`rollback.sh`):** **49.5 s** total (staging restore & verify while live shop stays up + pre-rollback safety backup + atomic swap); **~40.5 s shop stop window**, exact pre/post totals verified (`297,406` transactions, `R$ 113,424,115.59`, `7,200` closes).

---

## Synthetic Dataset Assumptions (Owner-Reviewable)

The deterministic generator (`server/tests/CapacityTool`, test-only, excluded from `infra/Dockerfile.api` via `Dockerfile.api.dockerignore`, and refused outside local empty or `loto-synthetic-disposable-v1`-marked disposable databases) created the following 2-year model (`seed=20261225`, anchor `2026-12-26`). Adjust any assumption if a real shop differs materially:

| Dimension | Assumption used | Total rows generated (3 shops, 2 years) |
| --- | --- | --- |
| Lotéricas (branches) | 3 active shops | 3 `Branches` |
| Cashboxes (terminals) | 4 per shop (+ 4 Tab + Cofre + Banco) | 30 `Accounts`, 12 `Terminals` |
| Business days | 600 business days (~24 months; first 22 months locked) | 7,200 `DailyCloses`, 50,397 `DailyCloseItems` |
| Daily volume | ~150 transactions/shop/day (cash, PIX, card, fiado, cheques, cofre) | 297,406 `Transactions` |
| Staff | 15 employees/shop (1 Admin, 2 Managers, 10 active Members, 2 inactive) | 45 `Users`/`Operators`, 23,400 `TimeEntries`, 45,588 `TimeEntrySegments` |
| Clients & fiado | 2,000 active clients/shop with recurring fiado sales & repayments | 6,000 `Clients` |
| Receivables & banking | Cheque installment plans, card settlement batches, monthly OFX imports | 73,722 `SettlementEvents`, 23,602 `BankReceipts`, 2,078 `CardSettlementBatches`, 72 `BankStatementImports`, 22,615 `BankStatementLines`/`Matches` |
| People & pay | Monthly pay items, commission fee postings, hour-bank openings/adjustments, special draws | 2,232 `EmployeePayItems`, 8,868 `EmployeeCommissionFeePostings`, 249 `HourBankEntries`, 24 `SpecialDraws`, 384 `SpecialDrawAllocations` |

---

## Tuning Applied to Production Compose

Based on the measured CPU saturation, ~924 MiB RAM footprint across all 4 active containers, and 19-connection peak:

- **PostgreSQL 16 (`infra/docker-compose.prod.yml`):**
  - `shared_buffers=512MB` (~2× the 265 MB 3-shop DB fits in shared buffers), `shm_size=256m`
  - `effective_cache_size=3GB` (reflects OS page cache on 8 GB host)
  - `work_mem=16MB` (4× default 4 MB to avoid external disk sorts on concurrent reports)
  - `maintenance_work_mem=256MB` (speeds up `VACUUM`, `ANALYZE`, index creation, and restores)
  - `max_connections=60` (3× headroom above the measured peak of 19)
  - `checkpoint_completion_target=0.9`, `wal_buffers=16MB`
  - `random_page_cost=1.1`, `effective_io_concurrency=200` (NVMe SSD)
- **API Npgsql pool (`infra/docker-compose.prod.yml` + `infra/scripts/api-secrets.sh`):**
  - `SERVER_DB_MAX_POOL_SIZE` defaults to `40` (`Maximum Pool Size=40;Timeout=15`), passed explicitly into the `api` container environment and reserving 20 PostgreSQL slots for `pg_dump`, `restore-db.sh`, `/app/efbundle`, `bootstrap-platform`, and health probes.
- **Container memory limits (`infra/docker-compose.prod.yml`):**
  - `postgres: 2g`, `api: 2g`, `web: 1536m`, `caddy: 256m` (total **5.75 GiB**, leaving **2.25 GiB** free for Ubuntu OS, Docker daemon, and Linux page cache; `web` kept at its original `1536m` ceiling).
- **Indexes added (`20261226135149_CapacityPerformanceIndexes` — 4/4 proven used via `pg_stat_user_indexes`, ~2.8 MB total):**
  - `IX_DailyCloseItems_DailyCloseId` (`4,552` scans, 616 kB)
  - `IX_Transactions_BranchId_AccountId_Date_Fiado` (`3,096` scans, 1,424 kB)
  - `IX_Transactions_BranchId_AccountId_Date_Unsessioned` (`1,627` scans, 824 kB)
  - `IX_Transactions_BranchId_LegacyChequePlan` (`258` scans, 8 kB)
- **Account deletion & envelope-search indexes (`20261231052737_AccountDeletionCapacityIndexes` — zero PostgreSQL extensions required, zero payload size cap):**
  - `IX_IdempotencyRequests_ReferencedUserIds` — native PostgreSQL GIN (`array_ops`) index on `IdempotencyRequests."ReferencedUserIds"` (`uuid[] NOT NULL DEFAULT '{}'::uuid[]`), populated via forward-only `Utf8JsonReader` across the 6 redactable login-owner JSON keys (`openedByUserId`, `recordedByUserId`, `submittedByUserId`, `approvedByUserId`, `conferredByUserId`, `actorUserId`) and SQL-backfilled for existing rows during migration. Unlike `to_tsvector` (which PostgreSQL caps at 1 MB per row and rejects large GoLive import envelopes), `uuid[]` has no response-body size cap and handles multi-megabyte (50,000+ row) GoLive envelopes cleanly.
  - `IX_DailyCloses_ActiveCustody` — partial B-tree index on `("CustodianUserIdAtStart", "CustodianOperatorId") WHERE "Active" = true AND "CustodyState" = 0` for `AccountDeletionRepository.HasCustody`.

---

## Measured Results (Final Code, Tuned Stack)

### Peak, Steady & Fault Recovery (2 vCPU / 8 GB Limits)

| Workload | Result |
| --- | --- |
| **Peak (C06):** 3 shops × 4 cashboxes opening, 144 sales (R$ 5,544.00), counting, submitting, finishing, approving + 14 manager reports concurrently | **10.22 s**, **0 errors**, exact DB totals verified |
| **Steady mixed 300 s (C06):** 10 concurrent users across all 3 shops (Admin/Manager/Member) running direct API reads, reports, `825` financial transactions (R$ 36,000.00), `200` new clients, and `2,232` Caddy HTTPS requests cycling across anonymous `/entrar` (Next.js SSR, ~1/3) and `/health/live` + `/health/ready` (Caddy → API, ~2/3); signed-in web pages and `/bff/*` unmeasured | **10,611 requests**, **0 errors**, exact DB totals verified; read p50 `98.1 ms` / p95 `1,322.5 ms`; write p50 `294.1 ms` / p95 `1,008.9 ms`; Caddy HTTPS (`/entrar` + `/health/*`) p50 `6.7 ms` / p95 `100.8 ms` |
| **Fault injection under active write load (C07):** live Mailpit stop + PostgreSQL restart + API restart during 80 concurrent idempotent commands across all 4 cashboxes | **80/80 confirmed**, **70/70 first-attempt successes matched byte-identical full canonical JSON body on replay** (remaining 10 failed mid-restart, succeeded on replay, and matched byte-identical on second replay), **0 duplicates**, **0 lost/half-written rows**, graceful mail `202`, exact DB totals |

### Endpoint Latency Highlights & Documented Target Misses (10 Concurrent Users, 40 Samples/Read, 10–40 Samples/Command)

Targets at 10 simultaneous users: ordinary reads ≤ 300 ms p95, reports ≤ 1,500 ms p95, write commands ≤ 500 ms p95.
**79 of 90** measured endpoints met their target with **0 errors** across all 90 endpoints (`149/149` role/edge snapshots verified identical in C04, plus 0 diff on the P1 open-period reclassification check across `Posted` and `Occurred` cutoff bases).

Key SQL and latency improvements (single-user SQL profile + 10-user 40-sample HTTP p95 on the tuned stack):

- `GET /report/cheques/open-aging`: DB **36,805.9 ms → 75.8 ms** (485× faster; rows 322M → 190k, zero seq scans; 10-user p95 timeout >30 s → 3,739 ms)
- `GET /report/management-overview`: DB **34,641.2 ms → 224.5 ms** (154× faster; rows 323.5M → 569k; 10-user p95 timeout >30 s → 8,803 ms)
- `GET /report/monthly-reconciliation` (locked / open): 10-user p95 **185.4 / 192.1 ms** (PASS; DB 1.7 / 1.6 ms)
- `GET /report/monthly-financial (locked)`: 10-user p95 **568.8 ms** (PASS; DB 24.1 ms)
- `GET /report/financial-result` (locked / open): 10-user p95 **704.6 / 704.3 ms** (PASS; DB 20.0 / 17.2 ms)
- `GET /report/fiado/aging` & `GET /report/fiado/balance`: 10-user p95 **1,298.1 / 785.4 ms** (both PASS; 4 / 3 SQL)
- `GET /report/timeentry-balance (30d)`: 10-user p95 **1,398.7 ms** (PASS; SQL 46 → 8 queries, DB 23.3 ms)
- `GET /bank-statement/{id}`: 10-user p95 **195.0 ms** (PASS; 245 SQL → 4 SQL, DB 2.6 ms)
- `GET /session/opening-proposal` & `GET /session (page 1)`: 10-user p95 **137.5 / 111.8 ms** (both PASS; DB 1.2 / 2.0 ms)
- Write commands passing (12–20 samples, 0 errors): `POST /session/start` (274.6 ms), `POST /transaction (fiado + leg)` (90.7 ms), `POST /transaction/fiado-payment` (29.4 ms), `POST /transaction/installment` (45.4 ms), `POST /transaction/safe-deposit` (46.8 ms), `PUT /session/{id}/items` (201.0 ms), `POST /session/{id}/conferir` (105.1 ms), `POST /session/{id}/submit` (57.5 ms), `POST /session/{id}/approve` (50.4 ms), `PUT /timeentry` (58.8 ms), `POST /client` (20.0 ms).

**Documented misses (11 of 90; left untouched to preserve business rules, security, and OpenAPI contract):**

| Endpoint | 10-user p50 / p95 (target) | Samples | Why it misses without a rule/contract change | Options for a future release |
| --- | --- | --- | --- | --- |
| `POST /user/login + /branch/session` | 1,593.0 / 1,921.6 ms (500 ms) | 10 | Intentional BCrypt work factor serialized across 10 simultaneous logins on 0.85 API vCPU. Weakening BCrypt is forbidden. | More API vCPUs (4 vCPU VPS); real shops stagger logins across operators. |
| `GET /report/management-overview` | 6,104.9 / 8,802.5 ms (1,500 ms) | 40 | Aggregates 11 report sections (59 SQL queries, 224.5 ms DB single-user) sequentially in one `REPEATABLE READ` snapshot; 10 simultaneous managers saturate 0.85 DB vCPU. | Upgrade to 4 vCPU or split overview into progressive section endpoints (contract change). |
| `GET /report/cheques/open-aging` | 3,101.8 / 3,738.8 ms (1,500 ms) | 40 | Single-user DB time is 75.8 ms (fast for 1–3 managers), but 10 simultaneous managers scanning 190k rows saturate the 0.85 DB vCPU cap. | Upgrade to 4 vCPU; realistic manager concurrency is 1–3, not 10 simultaneous full-aging refreshes. |
| `GET /report/timeentry-balance (365d)` | 1,206.8 / 2,053.6 ms (1,500 ms) | 40 | SQL dropped 46 → 8 queries (33.4 ms DB), and the 30-day window passes (`1,398.7 ms`), but 10 simultaneous 365-day requests run full-branch C# daily balance projection and serialize multi-megabyte attendance day arrays on 0.85 API vCPU. | Add optional `includeAttendanceDays=false` summary mode or paginate operators (contract change). |
| `GET /report/upcoming-settlements` | 980.0 / 1,710.8 ms (1,500 ms) | 40 | Single-user DB time is 33.2 ms; at 10 simultaneous callers it sits right on the 1.5 s boundary under the 0.85 DB vCPU cap (`1,299–1,711 ms` across runs). | Re-verify on real 2-vCPU KVM without fixed per-container 0.85 cap, or upgrade to 4 vCPU. |
| `GET /client` (2k clients) | 566.5 / 1,213.4 ms (300 ms) | 40 | DB time is 5.5 ms, but the endpoint returns all 2,000 branch clients unpaginated; 10 concurrent JSON serializations saturate 0.85 API vCPU. | Add cursor/page pagination (contract change). |
| `GET /people/pay-item` | 188.3 / 317.6 ms (300 ms) | 40 | DB time is 1.2 ms; returns all 744 branch pay items unpaginated, tipping slightly over 300 ms at 10 concurrent users on 0.85 API vCPU. | Add pagination or year/month filter (contract change). |
| `GET /session/{id}`, `/review`, `/history` | 119.3–285.6 / 318.7–592.5 ms (300 ms) | 40 | DB time is 1.7–4.4 ms (single-user / p50 all under 300 ms); 10-user p95 tail reflects 0.85 vCPU CFS quota contention across 9–11 small EF round-trips per session detail payload. | Re-verify on real Linux KVM 2; coalesce session detail read queries or upgrade to 4 vCPU if needed. |
| `POST /transaction (ordinary)` | 109.0 / 538.4 ms (500 ms) | 40 | Low-contention p50 is 109.0 ms; the benchmark funnels 10 concurrent writers into 4 cashboxes (2.5× per-cashbox advisory-lock serialization). | Expected per-cashbox locking invariant (1 operator per cashbox in real life). |

### Account Security Under Three-Shop Write Load & Signed-In Web / BFF Measurements

Measured on the same 2-year 3-shop synthetic dataset plus **10,000 `IdempotencyRequests` rows (including 5 multi-megabyte >2 MB / 50,000-row GoLive-sized envelopes)** (`CapacityTool measure-open`) inside the planned container limits (`postgres: 0.85`, `api: 0.85`, `web: 0.20`, `caddy: 0.10` vCPU; `5.75 GiB` RAM):

#### 1. Account Deletion SQL & Response-Envelope Search (Legacy `LIKE` vs `AccountDeletionCapacityIndexes`)

| Query (at 2-year 3-shop + 10,000 `IdempotencyRequests` incl. 5 >2 MB GoLive-sized envelopes) | Before (unindexed `LIKE` / full scan) | After (`AccountDeletionCapacityIndexes`) | Result parity |
| --- | --- | --- | --- |
| `IdempotencyRequests` envelope search during erasure | `27.270 ms`, `Seq Scan`, `1,527` shared blocks | **`0.321 ms`** (85× faster), **`Bitmap Heap Scan`** (`IX_IdempotencyRequests_ReferencedUserIds`), **`38` shared blocks** (40× fewer) | Identical (`3/3` rows matched, `redactionVerified=true`; verified with real 50,000-row GoLive upload in `AccountDeletionHttpTest.EnvelopeSearchIndex_RedactsIdenticallyAndUsesGinIndex_IncludingLargeGoLiveUpload` and >2 MB migration backfill in `DurableSecurityMailDeliveryMigrationTest`) |
| `DailyCloses` `HasCustody` check (7,200 closes) | `15.091 ms`, `426` shared blocks | **`0.030 ms`** (503× faster), **`1` shared block** (`IX_DailyCloses_ActiveCustody`) | Identical (`Active = true AND CustodyState = 0`) |
| `IdempotencyRequests` by `UserId`, `SessionEvents`/`SessionCountAttempts` by actor, `HasHandover` | `0.023–0.177 ms` (already indexed) | `0.011–0.035 ms` (indexed) | Unchanged |

#### 2. Who Waits During Account Deletion, Password Change & Invitation While Three Shops Work

Three shops (2 concurrent writers per shop = 6 total background writers) ran continuous financial writes (`8,520` total writes, **`0` errors**) while `POST /user/change-password`, `POST /invitation`, and `POST /user/delete-account` executed against Shop 1 members (`n = 5` commands per operation; reported as **median / max** because `n = 5` is too small for a meaningful p95). PostgreSQL `pg_stat_activity` (`wait_event_type = 'Lock'`) was polled every 25 ms throughout every phase to directly observe lock waits rather than inferring them from latencies alone:

| Operation (`n = 5` commands) | Command median / max (`n = 5`) | Shop 1 overlapping writes (p50 / p95 / max) | Shops 2 & 3 overlapping writes (p50 / p95 / max) | Direct `pg_stat_activity` lock waits (25 ms poll) | Who waits? |
| --- | --- | --- | --- | --- | --- |
| **Baseline (no account command)** | — | `7.2 / 62.4 / 76.3 ms` (`n = 798`) | `7.1 / 62.5 / 81.5 ms` (`n = 1,594`) | `0` samples (`maxWaitingBackends = 0`) | Nobody. |
| **`POST /user/change-password`** | `2,599.3 / 5,091.5 ms` (BCrypt on `0.85` vCPU) | `13.4 / 102.0 / 553.5 ms` (`n = 514`) | `14.8 / 101.1 / 553.6 ms` (`n = 1,017`) | `0` samples (`maxWaitingBackends = 0`) | **Zero lock waits.** `AccountCommandFence` acquires `pg_advisory_lock_shared` on every signed-in non-GET write (`Shop` for branch tokens, `Principal` for global tokens), so `change-password` holds only a shared principal lock on the caller's own `UserId`. Symmetric write latency bump across all 3 shops is BCrypt CPU contention on `0.85` vCPU. |
| **`POST /invitation`** | `104.1 / 777.9 ms` | `10.1 / 90.0 / 93.6 ms` (`n = 75`) | `9.9 / 90.0 / 97.4 ms` (`n = 149`) | `0` samples (`maxWaitingBackends = 0`) | **Zero lock waits.** Scoped only to `(branch, email)` security advisory lock; unrelated cashbox writes proceed freely. |
| **`POST /user/delete-account`** | `1,911.5 / 2,598.7 ms` (BCrypt runs outside fence) | `10.1 / 97.8 / 385.7 ms` (`n = 468`) | `9.2 / 94.6 / 201.0 ms` (`n = 1,096`) | `27` samples with `wait_event = advisory`, **`maxWaitingBackends = 2`** | `AccountCommandFence` takes shared locks (`pg_advisory_lock_shared`) on signed-in writes and skips `DeleteAccount`; `DeleteAccountUseCase` acquires the exclusive `pg_advisory_xact_lock` on the deleting user's own branches via `SecurityCoordination.TryAcquire`. Because the `pg_stat_activity` sampler counts total waiting backends without per-shop identity, we **infer** from `maxWaitingBackends = 2` (matching Shop 1's 2 writers), the flat Shops 2 & 3 latencies (`9.2 / 94.6 / 201.0 ms`), and the shop-scoped exclusive lock that only Shop 1's writers pause briefly while Shops 2 & 3 never wait. |

#### 3. Signed-In Web Pages & `/bff/*` Through Caddy HTTPS

Measured for **45 seconds** with **6 concurrent signed-in Admin and Member browser-like sessions** (real Next.js cookie jars across all 3 shops) over Caddy HTTPS (`TLS internal`):

- **Total requests:** **`599`** (`300` signed-in Next.js SSR pages + `299` authenticated `/bff/*` proxy calls), **`0` errors**.
- **Signed-in SSR summary (7 routes):** p50 **`604.1 ms`**, p95 **`1,506.9 ms`**, max `2,494.6 ms` (`/filiais` `409.0 / 1,209.4 ms`, `/conta` `604.1 / 1,194.9 ms`, `/clientes` `507.9 / 1,501.9 ms`, `/transacoes` `700.3 / 1,598.0 ms`, `/relatorios/dashboard` `888.3 / 1,609.8 ms`, `/gestao/fila` `789.0 / 1,710.3 ms`, `/turno/hoje` `702.7 / 1,708.7 ms`).
- **Authenticated `/bff/*` summary (7 routes):** p50 **`185.2 ms`**, p95 **`514.6 ms`**, max `2,378.1 ms` (`/bff/session` `88.7 / 193.7 ms`, `/bff/api/branch/current` `105.8 / 403.6 ms`, `/bff/api/operator/self-context` `198.6 / 514.6 ms`, `/bff/api/operator` `210.0 / 501.8 ms`, `/bff/api/report/manager-queue` `195.1 / 497.5 ms`, `/bff/api/invitation` `200.1 / 499.5 ms`, `/bff/api/transaction` `198.1 / 593.9 ms`).
- **Container footprint during signed-in web + BFF load:** `web` peaked at **`216.8 MiB`** (`14.1%` of its `1.5 GiB` limit — substantial RAM headroom) and pegged at **`19.3–20.2%` CPU** (100% of the artificial `0.20` vCPU cap in `docker-compose.capacity.yml`, explaining the 1.2–1.7 s SSR tail); `caddy` stayed at **`14.8 MiB`** / `2.3%` CPU; `api` `150.4 MiB` / `8.8–11.7%` CPU; `postgres` `429.3 MiB` / `3.0–4.2%` CPU (`811.3 MiB` total across all 4 containers). On the real 2-vCPU KVM without fixed per-container `0.20` vCPU caps, Next.js SSR bursts can borrow idle CPU cycles cleanly.

---

## Numbers That Mean "Time for a Bigger Server" (or Managed PostgreSQL)

Upgrade from Hostinger KVM 2 (2 vCPU / 8 GB) to KVM 4 (4 vCPU / 16 GB) and/or move PostgreSQL to a managed database when **any** of these occur:

1. **Sustained CPU > 70%** for >15 minutes during business hours (or `api` / `postgres` container CPU throttling visible in `docker stats`).
2. **Database size > 1.5 GB** (around 10+ shops over 3 years, approaching `shared_buffers=512MB` working-set pressure) or **available VPS disk < 25%**.
3. **Encrypted backup + restore exceeds 60 seconds** each, or deploy shop-stop window exceeds **2 minutes**.
4. **PostgreSQL connections regularly exceed 40** (`> 65%` of `max_connections=60`).
5. **Memory usage across containers exceeds 4.5 GiB** (or host swap activity becomes non-zero).
6. **Operational trigger (Milestone 9 decision):** before the pilot shop stops using Access, move PostgreSQL to a managed service, and revisit single-VPS sizing when a 2nd shop joins (and before onboarding shop #4).

---

## How to Repeat the Measurement

All tools are test-only and refuse non-local databases, non-disposable database names (including `loto_dev_local`), or non-empty databases without the `loto-synthetic-disposable-v1` marker (`DisposableDatabaseGuard` + `SyntheticShopGenerator`):

```bash
# 1. Start the planned-limits stack with a local disposable env file (outside Git)
set -a && source ~/.loto-lanes/capacity/demo.env && export SERVER_SECURITY_MAIL_PASSWORD="${SERVER_SECURITY_MAIL_PASSWORD:-}" && set +a
docker compose --env-file ~/.loto-lanes/capacity/demo.env -p loto-capacity-demo \
  -f infra/docker-compose.prod.yml -f infra/docker-compose.capacity.yml up -d --wait

# 2. Seed deterministic 2-year dataset (3 shops, 4 cashboxes each, 600 business days)
DB_CONN="Host=127.0.0.1;Port=${LOTO_CAPACITY_PG_PORT};Database=${SERVER_DB_NAME};Username=${SERVER_DB_USERNAME};Password=${SERVER_DB_PASSWORD}"
ASPNETCORE_ENVIRONMENT=Development DOTNET_ENVIRONMENT=Development \
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release -- \
  seed --connection "$DB_CONN" --allow-disposable-seed --summary-file ~/.loto-lanes/capacity/seed-summary.json

# 3. Verify API business rules (C02) and run SQL profiling + 10-user HTTP benchmark (C03/C04)
ASPNETCORE_ENVIRONMENT=Development DOTNET_ENVIRONMENT=Development \
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release -- \
  verify-api --base-url "http://127.0.0.1:${LOTO_CAPACITY_API_PORT}" --summary-file ~/.loto-lanes/capacity/seed-summary.json
ASPNETCORE_ENVIRONMENT=Development DOTNET_ENVIRONMENT=Development \
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release -- \
  benchmark --base-url "http://127.0.0.1:${LOTO_CAPACITY_API_PORT}" --summary-file ~/.loto-lanes/capacity/seed-summary.json \
  --out-dir ~/.loto-lanes/capacity/recheck --concurrency 10 --iterations 40

# 4. Run busy-day peak & 300s mixed steady (C06), 80-cmd/4-cashbox fault recovery (C07), and ops at size (C08)
bash infra/tests/c06-peak-steady.sh ~/.loto-lanes/capacity/demo.env loto-capacity-demo ~/.loto-lanes/capacity/seed-summary.json ~/.loto-lanes/capacity/recheck/c06 --steady-seconds 300
bash infra/tests/c07-fault-recovery.sh ~/.loto-lanes/capacity/demo.env loto-capacity-demo ~/.loto-lanes/capacity/seed-summary.json ~/.loto-lanes/capacity/recheck/c07
bash infra/tests/c08-ops-at-size.sh ~/.loto-lanes/capacity/demo.env loto-capacity-demo ~/.loto-lanes/capacity/recheck/c08
# 5. Measure account deletion/password/invitation under 3-shop writes + signed-in Web SSR & /bff/* through Caddy
ASPNETCORE_ENVIRONMENT=Development DOTNET_ENVIRONMENT=Development \
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release -- \
  measure-open --base-url "http://127.0.0.1:${LOTO_CAPACITY_API_PORT}" \
  --connection "$DB_CONN" --summary-file ~/.loto-lanes/capacity/seed-summary.json \
  --web-url "https://localhost:${CADDY_HTTPS_PORT}" --out-dir ~/.loto-lanes/capacity/recheck/open \
  --idempotency-count 10000 --bff-duration 45 --bff-concurrency 6
```

---

## What Only the Real VPS Can Prove

The following cannot be proven on a local macOS Docker Desktop VM and must be verified once the real Hostinger KVM 2 VPS is provisioned:

1. **Real Linux KVM CPU performance & shared 2-vCPU burst behavior:** Apple Silicon virtualization and fixed per-container CFS caps (`0.85`/`0.85`/`0.20`/`0.10`) differ from x86_64 KVM vCPUs sharing 2 cores (especially BCrypt login throughput, Next.js SSR bursts above `0.20` vCPU, and tight p95 tails near 300 ms / 1,500 ms).
2. **Real NVMe fsync & WAL flush latency:** Docker Desktop's virtual disk layer does not match bare-metal/KVM NVMe write barriers during heavy checkpoints, `pg_dump`, and `restore-db.sh`.
3. **Real WAN / TLS / Cloudflare + Caddy RTT:** External mobile/web client latency, Let's Encrypt ACME issuance, and Cloudflare R2 backup upload throughput (`aws s3 cp`) over the public internet.
4. **Real systemd, UFW, SSH, and reboot recovery:** `loto-backup.timer`, `unattended-upgrades`, kernel OOM behavior, and unattended boot recovery after a VPS power cycle.
5. **Hosted GitHub Actions runner confirmation:** The fixed `production` CI job and upgraded Node 24 actions are verified locally on Linux Docker Compose `v5.1.3` and Linux containers, and will only be confirmed on GitHub's hosted runners after the owner pushes.
