# Lotero — Web Milestones

> **Status:** Active
> **Draft started at** 2026-10-14
> **Approach:** Next.js App Router over the backend-owned contract, built screen by screen from the design system

This file is the general milestone list for the `web/` area. Detailed phases with checkboxes are written just-in-time when a milestone starts, following the `server/docs/milestones.md` convention, and executed phase by phase. Cross-area docs reference these milestones as **Web M1**, **Web M2**, …

**Web and mobile share one numbering.** `mobile/docs/milestones.md` uses the same milestone numbers for the same scope, so **Web M5 ∥ Mobile M5** always means the same feature area on both platforms. The foundation (M1–M3) is proven on web first; from M4 on, each same-numbered pair runs in lockstep against one screen blueprint.

### Standing rules

- **The backend owns behavior.** The web app renders what the API returns and calls what the catalog names. It never recomputes balances, variances, due amounts, or permissions the server already decides — preview endpoints exist for exactly that. Money is display-only by default; any unavoidable client arithmetic goes through the integer-cents helpers in `@loto/core`.
- **The screen catalog is the spec.** Every screen is built from its `design/docs/screens.md` entry (data, actions, states, navigation) and its `design/specs/screens/` blueprint (layout). A screen named in the catalog's **gap → screen map** is not built — or is built only outside the gated feature, when the map row carries a feature qualifier — until that gap is resolved and the entry re-synced. The map is authoritative; inline pointers are mirrors.
- **Design system only.** Components follow `design/specs/components/`; styling uses semantic and domain tokens through the web Tailwind preset. Raw hex/rgb literals and primitive-token references fail lint everywhere except the token-adapter module. Light and dark ship together from Web M3 on.
- **Server-first rendering.** Server Components fetch with raw `@loto/api` functions; client components use `@loto/api/queries` hooks. Suspense boundaries and skeletons cover every loading state the catalog names.
- **Thin BFF, auth only.** Route handlers own login, branch session, renewal, logout, and the cookie-to-bearer forwarding of browser calls (see `web/AGENTS.md`). Nothing else goes through them without a recorded, concrete web-only reason.
- **Verbatim errors.** `ResponseErrorJson.ErrorMessages` render as the server sent them, through the shared `ApiError` normalization. No client-side rewording of server errors.
- **Branch clock, not device clock.** Business-day defaults come from `GET /branch/current` and are never passed through device-timezone conversion.
- **Screen definition of done** (every feature milestone, every screen): all catalog states (loading · empty · error · success and the named variants), pt-BR copy per `copy-guidelines.md`, formatting through `@loto/core`, keyboard and screen-reader paths per the design 0.4.2 accessibility patterns, both themes, and an end-to-end test of the screen's **primary job** against a locally running API.
- **Impeccable is a standing refinement step.** After a screen meets its blueprint, run the Impeccable critique/polish pass with the token vocabulary loaded so refinements stay inside the system; changes it suggests outside the tokens or the component contract go back to design, not into code.
- **Standing gates:** `pnpm -r typecheck`, `pnpm -r lint`, `pnpm format:check`, and the web production build stay green on every commit touching `web/`. Unit tests (Vitest) and end-to-end tests (Playwright) arrive with Web M2 — the first web logic worth testing.

### Area dependency map

- **Shared M1** (workspace, base tsconfig, root lint/format, package skeletons) → Web M1.
- **Shared M2** (generated client, client core with the token-provider interface and `ApiError`) → Web M2. **Shared M3** (`@loto/core` formatters and label maps) → Web M4, the first milestone that renders business data.
- **Design 0.4.2** (cross-screen patterns: session expiry, idempotent submits, uncertain-save outcomes, unsaved input, concurrency, online-only, accessibility) → Web M2 implements the plumbing for those patterns.
- **Design M2** (tokens) → Web M3 Phase 1; **Design M3** (component contract) → the rest of Web M3.
- **Design M4** (per-feature screen blueprints, written just-in-time) → each feature milestone, Web M4–M11.
- **Server gates per feature:** M7.7 Phase 5 (gaps A, H, L, S) gates the fiado and pairing features; server M8 (gaps C, N, U, V) gates Web M11 and the U/V qualified features elsewhere; server M9 aligns with Web M12.
- **Server M11 tripwire delivered.** The manager-queue rename already landed before Shared M2; baseline `f424deb` includes M11 `18012d5`. Web M1 consumes the committed source packages without regeneration.
- **Mobile:** Mobile M1 may run in parallel with Web M1. Mobile M2 and M3 follow the patterns Web M2 and M3 lock. From M4 on, Web MN ∥ Mobile MN.
- **Flow-alignment plan (owner, 2026-10-26; server `milestones.md` _Flow-alignment plan_).** All before release. **Batch B — real cashier day** is Web M4–M5 plus the Batch B increments of M6 (transaction entry: fiado sale, repayment, cofre deposit, inline opening from an operation) and M7 (per-session review and approval) — never Batch C's settlement work — against server M9.6 (sessions, inline opening, blind count/Conferir, handover, close-form entries, separation of duties, fiado boundaries, cofre transfer) and Design M4 Phase 9 (4.9.1–4.9.8); its demonstration is complete seeded journeys in the running app. **Batch C** adds receivables, reconciliation, P&L and shortages to Web M6/M8 against server M9.7 (Design 4.9.9–4.9.12). **Batch D** adds the employee statement, hour bank, special draws, opening count and Access import to Web M8–M10 against server M9.8 and M10 (Design 4.9.13–4.9.15). Ease-of-use principle: the screen supplies known information and asks only for physical observations or decisions the system cannot infer; extra controls appear only on a discrepancy or exception.

### Milestone overview

| #       | Name                           | Main precondition                         | Output                                                                  |
| ------- | ------------------------------ | ----------------------------------------- | ----------------------------------------------------------------------- |
| **M1**  | Next.js Scaffold               | Shared M1                                 | `@loto/web` in the workspace, lint/format/style baseline, compile proof |
| **M2**  | Session & Data Plumbing        | Shared M2, design 0.4.2                   | Auth BFF, API client wiring, query layer, cross-screen pattern plumbing |
| **M3**  | Design System Implementation   | Design M2 + M3                            | Tailwind token preset, themes, primitive components, `/styleguide`      |
| **M4**  | Entry & Navigation Shell       | Web M2 + M3, Shared M3, Design M4 (shell) | Login, Branch picker, Gestão ↔ Meu turno shell, route guards            |
| **M5**  | Operator Day                   | Web M4, Design M4 (day close)             | Operator Day Cockpit, Open day, Close day, Fix & resubmit               |
| **M6**  | Transactions Ledger            | Web M5, Design M4 (ledger)                | Create, Edit, list, installment plan, client statement, payment         |
| **M7**  | Manager Work Queue & Approvals | Web M5 + M6, Design M4 (queue)            | Manager Work Queue, Daily-close approval                                |
| **M8**  | Reports & Month Lock           | Web M7, Design M4 (reports)               | Six management reports including Monthly reconciliation + lock          |
| **M9**  | Time & Self-Service            | Web M4, Design M4 (time)                  | Clock in / out, Time-entry management, both self-service summaries      |
| **M10** | Admin & Configuration          | Web M4, Design M4 (admin)                 | The nine admin/configuration screens                                    |
| **M11** | Account & Onboarding           | Server M8, design 0.4.6                   | The auth & account screen set, Plataforma, guided employee flows        |
| **M12** | Release Readiness              | Server M9                                 | Deployment, CI gates, audits, observability                             |

The M11 report screens (Dashboard, Upcoming settlements, Monthly financial — gap Q) ship in Web M8 now that server M11 shipped and their blueprints exist (Design 4.8.4). The flow-alignment plan adds its screens to M5, M6, M7, M8, M9 and M10 (sections below), all before M12.

---

## Milestone 1 — Next.js Scaffold

**Goal:** Stand up `@loto/web` inside the existing pnpm workspace — Next.js App Router, TypeScript on the shared base config, the web lint/format/styling baseline including the raw-color gate — and prove that the `@loto/api` and `@loto/core` source packages compile in both Server and client components, so Web M2 starts on a working app.

**Scope boundary:** Tooling, configuration, and an app skeleton only. No auth, no API calls, no tokens (Web M3), no screens. Touches nothing under `server/`, `design/`, `shared/`, or `infra/`; root files change only where a phase names them.

**Precondition:** **Shared M1 complete** — `tsconfig.base.json`, the root ESLint and Prettier configs, and the `@loto/api` / `@loto/core` skeletons with their two-entry export map. At the selected baseline `f424deb`, Shared M1 and the Shared M2 source client are delivered; core remains `export {}` until Shared M3. Shared acceptance status remains owned by Shared.

**Key behaviors:**

- **Versions are verified at implementation time** — Next.js, React, Tailwind, and helper libraries at their current stable releases, checked against the official release sources and recorded in the phase notes, as Shared M1 did for Node and pnpm.
- **ESM only**, `"type": "module"`, named exports everywhere except the files Next requires to default-export (pages, layouts, route conventions, config).
- **Source packages, no build step:** `transpilePackages` lists `@loto/api` and `@loto/core`; nothing in `shared/` gains a `dist/`.
- **Configuration is injected by the app.** Web reads its environment in one server-only module; `shared/` never reads `NEXT_PUBLIC_*`. Because browser calls go through the route-handler BFF (Web M2), the API base URL is a server-side variable and never needs a `NEXT_PUBLIC_` copy.
- **No color can drift before the tokens exist.** Tailwind's default palette is cleared and raw color literals fail lint from this milestone on; Web M3 adds the token preset and the primitive-reference ban.

### M1 criterion coverage and verification plan (2026-10-21)

Baseline: clean at `f424deb`; Node 26.6.0 / pnpm 10.34.6. All 15 criteria are independently accepted.

| Criteria | Artifact / behavior                                                    | Meaningful verification                                                                    |
| -------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1.1–1.3  | Package, strict tsconfig, Next source transpilation and typed routes   | Install, route type generation, typecheck, production build                                |
| 1.4–1.5  | pt-BR conventions, boundaries, private environment example, ignores    | Real browser home/404, inspect boundary modules, missing/invalid env checks                |
| 2.1–2.2  | Next/hooks lint plus named exports and raw-color gates                 | Positive/negative AST and CSS fixtures, lint CLI negative checks                           |
| 2.3–2.4  | Empty default palette, cn, CVA dependency, root format contract        | CSS build, cn resolution, workspace format check                                           |
| 3.1–3.2  | Server API runtime/type imports, core namespace, client hook/key entry | Production build and browser render; disabled hook/provider context proof without requests |
| 3.3      | Server-only validated URL                                              | Validation tests, build failures, browser asset inspection                                 |
| 3.4, 4.2 | Reproducible source install/build and browser                          | Frozen clean copy, workspace checks, production browser smoke, Shared drift check          |
| 4.1      | App guide + owning milestone evidence                                  | Exact pins, official links, overrides and limitations below                                |

### Phase 1 — App scaffold

- [x] **1.1** Add `web/package.json`: name `@loto/web`, `"private": true`, `"type": "module"`, scripts `dev`, `build`, `start`, `typecheck` (`tsc --noEmit`), `lint`, `format`, `format:check` matching the root fan-out names; dependencies on Next.js, React, and React DOM at the verified versions; `@loto/api` and `@loto/core` as `workspace:*` dependencies.
- [x] **1.2** Add `web/tsconfig.json` extending `../tsconfig.base.json`, with the Next.js plugin, `jsx: "preserve"`, and the `@/*` → `src/*` alias. Override base module settings only where Next requires it, and record each override with its reason in a comment.
- [x] **1.3** Add `web/next.config.ts`: `transpilePackages: ["@loto/api", "@loto/core"]` and `reactStrictMode`; adopt typed routes if stable in the verified version. No rewrites, middleware, or route handlers yet.
- [x] **1.4** Add the App Router skeleton under `web/src/app/`: root `layout.tsx` with `<html lang="pt-BR">` and Lotero metadata, a placeholder `page.tsx`, `loading.tsx`, `error.tsx`, `global-error.tsx`, and `not-found.tsx`. Route groups (`(auth)`, `(branch)`) are created by the milestones that fill them — no empty scaffolding.
- [x] **1.5** Extend the root `.gitignore` with the Next.js block (`.next/`, `next-env.d.ts`, `.env*.local`, `out/`) and add `web/.env.example` documenting every variable the app reads.

### Phase 2 — Lint, format, and styling baseline

- [x] **2.1** Add `web/eslint.config.mjs` layering Next's flat config (core web vitals) and the React Hooks rules over the root config, plus a named-exports rule with the Next file-convention exemptions.
- [x] **2.2** Add the **raw-color gate**: a lint rule that rejects hex, `rgb()`, `hsl()`, and named-color literals in TS/TSX and Tailwind arbitrary color values (`bg-[#…]`, `text-[rgb(…)]`), with a single exemption path for the future token-adapter module. Prove it with a throwaway violation that fails, then remove it.
- [x] **2.3** Install Tailwind at the verified version with its default color palette cleared, `tailwind-merge`, and one variant helper (choose `class-variance-authority` or `tailwind-variants` in-phase and record why). Add the `cn()` helper in `src/lib/`.
- [x] **2.4** Confirm the root Prettier config applies unchanged to `web/`; adopt Tailwind class sorting only if it fits the root config without per-area divergence, and record the outcome.

### Phase 3 — Workspace integration proof

- [x] **3.1** The placeholder page (a Server Component) imports actual API types/runtime values and the empty runtime namespace from `@loto/core` and renders technical evidence through them — proving server-side source-package compilation.
- [x] **3.2** A small `"use client"` component imports from `@loto/api/queries` and renders inside the page — proving the client entry compiles and stays separate from the server-safe root entry.
- [x] **3.3** Add `src/config/server-env.ts` (`server-only`): reads and validates `LOTO_API_BASE_URL` at startup with a clear failure message; documented in `.env.example`.
- [x] **3.4** From the repo root: `pnpm install`, `pnpm -r typecheck`, `pnpm -r lint`, `pnpm format:check`, and `pnpm --filter @loto/web build` all green; `pnpm --filter @loto/web dev` serves the placeholder page.

### Phase 4 — Docs sync + close-out

- [x] **4.1** Update `web/AGENTS.md` with the verified version pins, the variant-helper choice, and any tsconfig overrides from 1.2. _(The BFF amendment, token rules, and Impeccable note landed with this milestones file on 2026-10-14.)_
- [x] **4.2** Done criteria: fresh clone → install, typecheck, lint, format check, and build green; the placeholder page renders in pt-BR; a raw color literal fails lint; no token, API call, cookie, or auth code exists yet; nothing under `shared/` gained a build artifact.

### M1 delivered state and verification (2026-10-21)

**Status:** Complete and independently accepted (all 15 criteria).

- Versions/compatibility sources and configuration choices are recorded in `../AGENTS.md`; exact pins live in `../package.json` and `../../pnpm-lock.yaml`. Next/React `16.4.2` / `19.3.1`, Tailwind `4.3.3`, CVA `0.7.1`; the native Tailwind 3 helper major differs intentionally.
- Server Components import real `@loto/api` runtime values and typing; the client entry runs a generated hook with `enabled: false` under the app-owned provider, verifying one query context in SSR and the browser without a request. The Turbopack alias pins the app's React and the build rejects foreign executable React or a second query path in SSR maps.
- Tailwind's color namespace is reset (`--color-*: initial`); client assets contain neither the private environment variable/URL nor default palette variables. The launcher loads env files with `@next/env` and validates the server-only URL before spawning Next; missing/invalid configuration exits 1 for dev/build/start.
- Raw-color gate: hex/RGB/HSL/named colors, arbitrary classes, aliased style values, CSS fallbacks, `@apply`/`@supports` params and standalone exported palettes fail. Outside style contexts only a whole trimmed color value fails, so copy such as `Bolão #123 confirmado` passes; named colors outside styles and mixed values under unrecognized style keys are the accepted trade-off. The only exemption is `src/theme/token-adapter.ts`.
- Verification: frozen install in an isolated copy; recursive typecheck/lint/format; 103 Shared + 6 Web + 7 Mobile tests at the time; production build with bundle identity check; real-browser placeholder/404/`lang="pt-BR"` smoke in production and dev with empty console; `generate:check` (287 files). Loading/error conventions compile but were not fault-injected.
- Install warnings retained: root ESLint 9 is deprecated; pnpm blocks esbuild/unrs-resolver install scripts by default without affecting builds.

---

## Milestone 2 — Session & Data Plumbing

**Goal:** Wire the web app to the API end to end — the route-handler BFF for the two-stage token model, the generated client running on the server and through the cookie-to-bearer layer in the browser, the TanStack Query provider, and the plumbing behind the design 0.4.2 cross-screen patterns — with no product screens yet.

**Scope boundary:** session/data foundation only. No finished Login, Branch picker, shell or business screen (Web M4), no token/component gallery (Web M3), no new IA destination. The gate redirects to the destinations fixed by the [shell blueprint route map](../../design/specs/screens/shell-and-identity.md) (`/entrar`, `/filiais`, role homes `/gestao/fila` and `/turno/hoje`); those screens are built by M4. Minimal technical fixtures exist only in the end-to-end build (below). Touches only `web/` and the root lockfile.

**Precondition:** Web M1 (accepted), Shared M2 (accepted, below), design 0.4.2 authored. Shared M3 is not required: M2 renders no business data, so no local formatter package is created.

### Stale assumptions corrected at the start of M2 (2026-10-21)

- **Logout revocation is shipped.** The earlier text said server-side revocation would arrive with server M8 and that logout would only clear cookies. Server M8 Phases 1–5 (accepted 2026-10-18) ship `POST /user/logout` (identity tier, body `{refreshToken}`, 204, idempotent): it revokes every active refresh token of that token's `SessionId`, which renewal preserves. Logout therefore calls it with the stored refresh token. Already-issued identity and branch JWTs are stateless and stay valid until their `exp` (60 minutes by default); the BFF drops them from the browser at once.
- **Shared M2 is accepted.** Phases 1–5 were independently accepted on 2026-10-18 and landed in `d095262`. This checkout consumes the later committed regeneration (M8 Phase 8 local subset, canonical v57): 123 operations — 10 anonymous, 10 identity, 103 branch.
- **Branch switch keeps device input in its old scope.** "Cleared on branch switch" applies to active state (queries, forms, versions, selections, origin, mode). The catalog (Branch switching; Durable scoped input) says input is persisted in its isolated scope before the old session is dropped and is restorable only after that branch is reselected and its grants rechecked; it is never shown in, or transplanted into, the new branch. M2 follows the catalog.
- **Forwarding design decided:** a same-origin catch-all route handler (`/bff/api/…`) as the client core's configured base URL. The browser's token provider returns `null`.

> **Shared M2 handoff (2026-10-17, S06; independently accepted 2026-10-18, landed `d095262`).** The client contract this milestone consumes, as delivered in `shared/api` (details in `shared/AGENTS.md`):
>
> - **Server side, per request:** create a client per request with `createApiClient({ baseUrl, getAccessToken })` and pass it as `{ client }` in a raw function's last argument. The process-wide `configureApiClient()` default suits the browser runtime. Each call snapshots its client, so concurrent requests never share a token provider.
> - **Browser through the BFF:** `baseUrl` may be a same-origin prefix such as `/api`, and a provider that returns `null` sends no `Authorization` header. Both forwarding designs named above therefore work without Shared changes; the choice stays in-phase here.
> - **The provider receives `{ method, path, authTier }`** on every call. `authTier` is `anonymous`, `identity` or `branch`, generated from each operation's published `security`. Role names are not part of it.
> - **Failures reject with one `ApiError`:** `kind`, `status`, `method`, `path`, the verbatim `errorMessages`, and `dispatched`. `isOutcomeUncertain(error)` marks the design 0.4.2 "Resultado não confirmado" cases.
> - **Per-call headers:** ordinary headers (for example tracing) may be passed in options. A caller value that conflicts with a generated `Idempotency-Key`, `If-Match` or `Content-Type`, and any caller `Authorization`, is refused before dispatch, so the BFF attaches the bearer itself.
> - **Shared never retries, renews, mints or replaces anything.** `Idempotency-Key` and `If-Match` are required arguments passed through unchanged, `ETag` is readable on raw results, and `toIfMatch`/`parseETag` implement §6.11. Generated hooks set no `retry`; keep mutation retries at 0.
> - `@tanstack/react-query` is a peer dependency (`^5.104.1`), so the app owns the instance and the `QueryClient`.

### Contract inventory (actual code at baseline `93e7d04`)

| Fact                                                                                                                                                                                                                     | Source                                                                                      | Consequence                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login → `{UserId, Name, Email, ResponseToken{Token, RefreshToken}}`; renew → new global token + refresh token; branch session → `{Token, Branch{Id, Name, …, Role}}`                                                     | `UserController`, `UserLoginUseCase`, `UserRenewTokenUseCase`, `CreateBranchSessionUseCase` | BFF keeps all three tokens; renewal never yields branch authority, so the branch session is recreated with `POST /branch/session`                                                                                       |
| One active refresh token **per user**: every login/renewal deactivates the user's other active tokens; renewal keeps `SessionId`                                                                                         | `RefreshTokenRepository.SaveRefreshToken`, `RefreshToken`                                   | Rotation races lose definitively; a second login (any device/browser) ends this one's renewal; concurrent renewals must be coalesced                                                                                    |
| Refresh lifetime 7 days; JWT lifetime `Token:ExpirationTimeInMinutes` (60); zero clock skew                                                                                                                              | `SharedValidators`, `JwtTokenService`, appsettings                                          | Cookie max-age 7 days; proactive renewal 30 s before `exp`                                                                                                                                                              |
| 401 sources: auth filters (`TOKEN_EMPTY/INVALID/EXPIRED/WITHOUT_USER`), in-action `FreshActor`/`RequireUser` (`TOKEN_INVALID`/`TOKEN_WITHOUT_USER`), wrong current password (`PASSWORD_WRONG`), renew (`REFRESHTOKEN_*`) | `AuthenticationService`, `SecurityRules`, use cases                                         | A 401 is a definite answer thrown before `Commit` in every authenticated use case, but the catalog forbids identifying expiry by message text: reads retry once after recovery, writes are never replayed automatically |
| Wrong token scope → 403 `TOKEN_WITHOUT_PERMISSION`; branch session for a missing/inactive membership → 404 `BRANCH_NOT_FOUND`                                                                                            | `AuthenticationService`, `CreateBranchSessionUseCase`                                       | No renewal for 403/404; 404 on recreation → branch gate                                                                                                                                                                 |
| Declared headers: `Idempotency-Key` on `POST /transaction`, `/transaction/installment`, `/transaction/fiado-payment`; `If-Match` on transaction update/cancel/finalize, daily-close items, setting update, lock-month    | generated `operations.ts`                                                                   | Forwarded byte for byte; `ETag` returned                                                                                                                                                                                |
| Credential-bearing or session-ending operations: login, Google challenge/sign-in, renew-token, logout, branch session, invitation register, change password                                                              | generated endpoints                                                                         | Never forwarded: BFF-owned now (login, renew, logout, branch session) or BFF-owned in Web M11                                                                                                                           |

### Phase 1 — Plan, inventory and test toolchain

- [x] **1.1** Phases and the acceptance map below are written before code; the stale claims above are corrected.
- [x] **1.2** Exact test pins compatible with the workspace (each published ≥ 14 days before 2026-10-21): Vitest `5.0.3` with Vite `8.3.2` (Shared's pair), jsdom `30.1.1`, Testing Library React `16.3.3` / DOM `10.4.2`, Playwright Test `1.64.0` driving the installed Google Chrome (`channel: 'chrome'`, no browser download). `test` runs the M1 Node tooling tests **and** Vitest; `test:e2e` needs the real stack and is separate.

### Phase 2 — Server session core (`src/server/session/`, server-only)

- [x] **2.1** Cookie model: identity, refresh and branch tokens plus session metadata in `__Host-` cookies, `HttpOnly; Secure; SameSite=Lax; Path=/`, 7-day max-age. Metadata (identity generation, scope generation, returned `UserId`/`Name`/`Email`, branch summary and role from the session response) holds no token and is not authority.
- [x] **2.2** Expiry reading uses only the JWT `exp` claim, server-side, to renew 30 s early; a token is never decoded for identity, role or permission.
- [x] **2.3** One renewal path: a process-wide single flight keyed by the SHA-256 of the refresh token, shared by the proxy and every route handler. Concurrent 401s/expiries coalesce; different users never share a flight; a successful rotation is reused by late holders of the same old token for 15 s (the across-tab peer result); a definitive 401 is final; an unknown outcome (transport/5xx) allows exactly one verification retry, then pauses. Branch-session recreation has its own single flight per identity token and branch.
- [x] **2.4** Generations fence late results: login, logout and branch selection/leave mint or end a generation and tombstone the previous one in-process; a renewal or session response that finishes for a tombstoned generation never writes cookies, so an old credential cannot resurrect a session.
- [x] **2.5** Server data access creates one `createApiClient` per request from that request's cookies (tier → cookie), uses the server-safe `@loto/api` entry and `cache: 'no-store'`; nothing user-specific is placed in the process-wide default.

### Phase 3 — Auth route handlers (`src/app/bff/session/…`)

- [x] **3.1** `POST /bff/session/login`: calls `POST /user/login`; on success sets identity/refresh cookies and resolves memberships (`GET /branch/my-branches`): zero → `no-memberships`, one → auto-open branch session, several → `choose-branch` with the list. Errors pass status, verbatim `ErrorMessages` and `Retry-After` through; the password is never stored, logged or echoed; JSON never carries a token.
- [x] **3.2** `GET /bff/session` returns the snapshot (`anonymous`, `no-memberships`, `choose-branch`, `branch`, `branch-unavailable`, `renewal-unconfirmed`) after proactive renewal and, when needed, branch-session recreation for the same branch.
- [x] **3.3** `POST /bff/session/branch {branchId}` opens a branch for this identity (fresh `POST /branch/session`; that branch's slot only; the branch generation survives an unchanged role; intent resumed only for the same e-mail and a matching branch); switching is navigation into another `/f/{branchId}` namespace — no command ends another tab's branch. _Per-tab context per owner decision D-M2-1 (2026-10-22, below); independently accepted 2026-10-22 for the local single-instance environment (see Independent re-review, below)._
- [x] **3.4** `POST /bff/session/logout` revokes the refresh session through `POST /user/logout` (renewing the identity first when it is expired), clears every session cookie whatever the outcome and reports `serverConfirmed: false` when revocation was not confirmed.
- [x] **3.5** Every BFF request requires the `x-loto-bff` header; state changes also require a same-origin `Origin` (and `Sec-Fetch-Site: same-origin` when sent). All BFF responses are `Cache-Control: no-store, private` and never contain a token.

### Phase 4 — Cookie-to-bearer forwarder (`src/app/bff/api/[...path]`)

- [x] **4.1** The allowlist is generated from Shared's committed operation map (method, template, tier, declared headers) into `src/server/bff/operations.generated.ts`, minus the credential/session operations above; `lint` fails on drift.
- [x] **4.2** Only that table reaches only `LOTO_API_BASE_URL`: strict path segments (no dot, encoded slash/backslash or empty segment), unknown method/path → 404 without dispatch, browser `Authorization` refused, request body capped at 1 MiB, redirects not followed.
- [x] **4.3** Fidelity: forwards `Content-Type`, `Accept`, `Idempotency-Key`, `If-Match` unchanged; returns status, body bytes (every `ErrorMessages` entry) and `Content-Type`, `ETag`, `Retry-After`, `Date`. No hop-by-hop headers, backend `Set-Cookie` or token reaches the browser.
- [x] **4.4** Renewal policy: proactive before dispatch; a forwarded 401 starts one recovery cycle; GET is re-sent once after a successful recovery; a non-GET is **never** replayed — its 401 returns verbatim with `x-loto-session: renewed|lost`. A request refused before forwarding (scope changed, session lost, renewal unconfirmed, CSRF, unknown operation) carries `x-loto-bff-error` and is provably not executed.
- [x] **4.5** Every forwarded call carries `x-loto-scope`; a mismatch with the cookie scope (another tab switched branch or user) is refused before dispatch. Browser cancellation aborts the backend request.

### Phase 5 — Session gate and intent

- [x] **5.1** Route policy from the blueprint route map: anonymous (`/entrar`, `/reset-password`, `/invitation`), identity (`/filiais`, `/plataforma`, `/conta`) and branch families; role home Member → `/turno/hoje`, Manager/Admin → `/gestao/fila`. Mode never changes role; role comes from the branch session (initially) and the live `GET /branch/current`.
- [x] **5.2** `src/proxy.ts` renews proactively and resolves the gate for every gated page request **before** render: anonymous → Login, identity with zero/several branches or a lost branch → Branch picker, one branch → auto-open; refreshed cookies reach the render and the browser.
- [x] **5.3** Server guards (`requireBranchSession`, `requireIdentity`) re-check the gate in layouts before any branch-scoped fetch.
- [x] **5.4** A gated branch deep link is stored as an unexecuted navigation intent (httpOnly cookie, validated same-origin path, bound to the known branch/email), cleared on logout and branch leave, and resumed only after a matching branch session; it is never an API request.

### Phase 6 — Browser data layer

- [x] **6.1** `SessionProvider` is seeded from the server snapshot (no token), re-reads `/bff/session` on BFF session signals, and notifies other tabs through `BroadcastChannel`.
- [x] **6.2** One scoped browser client (`/bff/api`, `null` token provider, scope header) and one `QueryClient` per session scope; ending a scope cancels and clears it and remounts the subtree, so a late response cannot populate another user/branch. Mutation retry 0; reads are not retried on 4xx.
- [x] **6.3** Branch clock: `GET /branch/current` exposes `BranchLocalDate`/`BranchLocalDateTime` as calendar strings and parts, never `Date`; refreshed on scope start, focus, reconnect and after 60 s; reports a branch-day change and the live role.
- [x] **6.4** A not-forwarded `session-lost`/`branch-unavailable`/`renewal-unconfirmed` answer re-reads the session and pauses writes; the gate takes over.

### Phase 7 — Mutation and device-input plumbing

- [x] **7.1** Operation records: `crypto.randomUUID()` key minted once per user intent, payload frozen before dispatch, persisted in the identity/branch partition so retry and reload reuse the same key and bytes; a new intent or a changed payload after a known rejection gets a new key.
- [x] **7.2** Outcome classification: not sent, auth refused, rejected, conflict, rate limited, uncertain (**Resultado não confirmado**) or confirmed. Uncertain keeps key and payload; same-key verification is offered only while the 24-hour window is provable from server `Date` headers (1-hour margin), otherwise reconciliation. No new key or unconditional resend.
- [x] **7.3** `ETag` → `If-Match` round trip with Shared's `parseETag`/`toIfMatch`; a guarded 409 keeps input, shows messages verbatim and offers **Recarregar e conferir**; versions stay in memory only.
- [x] **7.4** Device drafts keyed by hashed returned e-mail + branch + context; refuse passwords, tokens, Google proof and capability values; corruption/unavailability reported, never thrown away silently; clearing touches only its own partition; restoring requires the current verified session and a caller-confirmed fresh read.

### Phase 8 — Verification and close-out

- [x] **8.1** Vitest suites for renewal single flight (bursts, rotation, two users, unknown outcomes), generations/races, gate resolution, forwarder fidelity/CSRF/unknown destinations/no token exposure, scope isolation, idempotency lifetime, stale versions, uncertain outcomes and draft privacy/restoration.
- [x] **8.2** Playwright against a real local .NET API + disposable PostgreSQL + local mail capture from this checkout: login → branch session → guarded read → renewal and renewal failure → logout, two-user isolation, cookies inspected in Chrome.
- [x] **8.3** Workspace typecheck/lint/format/test, Web production build and bundle check, Shared generation drift check; inherited doc-sync result reported separately.
- [x] **8.4** `web/AGENTS.md` records durable decisions; the evidence below records commands and results.

### M2 acceptance map

| Criteria | Behavior / artifact                                                           | Meaningful check                                                                |
| -------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1.1–1.2  | This plan; `package.json`, `vitest.config.ts`, `playwright.config.ts`         | Install, `pnpm --filter @loto/web test`, `test:e2e`                             |
| 2.1–2.5  | `src/server/session/*`, `src/server/api.ts`                                   | Unit: cookie attributes, single flight, tombstones; e2e: cookie flags in Chrome |
| 3.1–3.5  | `src/app/bff/session/**`                                                      | Unit: CSRF, no token in JSON; e2e: login/branch/logout journeys and revocation  |
| 4.1–4.5  | `src/app/bff/api/[...path]`, `src/server/bff/*`, `tooling/bff-operations.mjs` | Unit: fidelity, unknown targets, renewal policy; e2e: guarded read, renewal     |
| 5.1–5.4  | `src/server/gate/*`, `src/proxy.ts`                                           | Unit: gate matrix; e2e: redirects before render, intent                         |
| 6.1–6.4  | `src/client/session/*`, `src/client/query/*`, `src/client/clock/*`            | RTL: scope isolation, late responses, clock                                     |
| 7.1–7.4  | `src/client/mutations/*`, `src/client/drafts/*`                               | Unit/RTL: key lifetime, classification, stale 409, draft privacy                |
| 8.1–8.4  | Tests, docs                                                                   | Commands and results below                                                      |

### M2 delivered state and verification (2026-10-22)

**Status:** Complete. All criteria, including 3.3 under decision D-M2-1, are independently accepted for the local single-instance environment (one Next instance on localhost, tabs sharing one cookie jar). Multi-instance hosting and real HTTPS stay with M12; no screen reader or touch device was used.

**What the implementation guarantees.**

- _Session authority (2.x, 3.x, 5.x)._ One renewal per rotation burst; two users never share a result; a late holder of a rotated token gets the peer result for 15 s, then `stale` (not logout); a definitive 401 is final with verbatim messages; an unknown outcome allows one verification retry, then pauses; a coordination-busy 409 retries once. Session commands are serialized per browser (non-secret `__Host-loto-device` id) and applied by compare-and-swap on the declared scope; superseded commands return 409 `session-scope-changed` without a backend call. A `stale` credential refusal never authorizes. After an unknown renewal or branch-session recreation outcome, writes are refused before dispatch (`renewal-unconfirmed`) while reads may continue. Cookies are `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`; JSON never carries a token or password; CSRF/415 refusals precede any API call.
- _Forwarder (4.x)._ Unknown/BFF-owned operations, unsafe or encoded segments, browser `Authorization`, stale scopes and bodies over 1 MiB are refused before dispatch. Tier bearer, `Idempotency-Key`/`If-Match` only where declared and byte for byte; status/body bytes, `ETag`, `Retry-After` and `Date` relayed; backend `Set-Cookie`/`Server` dropped; `no-store, private`. A GET is recovered once after a 401; a write is dispatched once and its 401 returned with `x-loto-session: renewed`; concurrent 401s make one renewal and one branch-session recreation; a lost upstream write answer is 502 without the not-forwarded marker.
- _Browser layer (6.x, 7.x)._ Late responses from an old scope are aborted and dropped; `SessionProvider` moves an authority boundary when a command starts and settles, so older reads never overwrite newer results. `OperationController` sends through its scope-bound client and signal and rechecks disposal/pause after every await. Operation records are accepted only when every recovery field is present, typed, consistent and bound to the same endpoint; otherwise they are quarantined until a deliberate discard. Unreadable storage mints nothing; recovery is explicit (`retryStorage`, `discardCorrupt`, `continueWithoutDeviceRecord`). Navigation intents with credential-like parameter names or JWT-shaped values are rejected. The branch calendar uses no `Date`/device clock.

**Per-tab branch context (D-M2-1, owner decision 2026-10-22: option 2).** Each tab's branch is its address under one namespace for every branch destination; no .NET contract changed.

| Area        | Implementation                                                                                                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes      | every branch destination under `/f/{branchId}/…` (`src/lib/branch-route.ts`); identity/account/global routes unchanged; unscoped branch paths wait for a chosen branch and resume inside its namespace                                                                             |
| Credentials | identity cookies plus one `__Host-loto-b-{branchId}` slot per branch (token, summary, branch generation), bound to the opening `sid`, at most 4 (oldest evicted; an evicted tab's slot reopens under the generation it declares); a leftover single branch cookie never authorizes |
| Selection   | the request's route branch (page, layout, server client) or `x-loto-branch` (BFF calls); a slot from another login never counts; a missing slot opens through `POST /branch/session`; the API re-verifies membership and role on every call                                        |
| Scope       | `{identity scope}.{branch generation}` per tab; commands compare the identity part; the forwarder refuses an ended or superseded branch generation (409)                                                                                                                           |
| Refusal     | a branch the identity cannot open is a 403 page (verbatim messages, link to `/filiais`) and a not-forwarded `403 branch-unavailable` for BFF calls; missing and foreign read alike                                                                                                 |
| Client      | identity `SessionProvider` at the root; a `BranchSessionProvider` + nested query scope per `/f/[branchId]` subtree; the deepest mounted scope is the default for generated hooks                                                                                                   |

**Boundaries and decisions.**

- Single flights, rotation memory and ended generations are in-process: M12 must choose sticky sessions or a shared store for more than one Next instance.
- The BFF sends no `X-Forwarded-For`; M12 hosting must forward the real client address and list the BFF in `ForwardedHeaders:KnownProxies`.
- Server rendering never renews (it cannot set cookies); the proxy renews first.
- Backend facts: logout returns 204 for an unknown token; API JWTs carry no unique id; issued identity/branch JWTs stay valid until `exp` after logout; a login over an existing session drops the old credentials from the browser without revoking them.
- Deferred to Web M11: BFF routes for Google sign-in, invitation registration and password change.

**Verification summary.** Recursive typecheck/lint/format; Shared 103 + Web 7 tooling + 109 Vitest + Mobile 7 at the time; fresh production build with bundle and client-asset checks; `generate:check` (287 files); real-stack Playwright (`e2e/stack.ts`: disposable PostgreSQL `postgres:16-alpine`, Mailpit `axllent/mailpit:v1.31.5`, this checkout's API with 1-minute tokens, `@example.invalid` identities seeded through supported flows) **20/20** in Chrome, including `e2e/branch-tabs.spec.ts` with several pages of one browser context and the M2 regression suite migrated to the namespace.

Iterating locally: `node e2e/stack-cli.ts start` (from `web/`) prints a state file; export it as `LOTO_WEB_E2E_STATE` to run `npx playwright test` repeatedly against that stack, then `node e2e/stack-cli.ts stop`. Without the variable, `test:e2e` starts and removes its own stack; it never touches `loto-postgres-local`, another worktree's database or a real mailbox.
---

## Milestone 3 — Design System Implementation

**Goal:** Turn the design system into running web code — the Tailwind token preset (light + dark), theme switching, every primitive in the component contract, and the browsable `/styleguide` gallery that `design/docs/milestones.md` (Design M3 note) assigns to the web build.

**Scope boundary / key behaviors:**

- **Token adapter:** a small preset module reads `design/tokens/*.json` at build time, resolves `{path.to.token}` references, and exposes only semantic and domain tokens to Tailwind (CSS variables per theme). It is the single exemption from the color lint gate; the primitive-reference ban lands here.
- **Themes:** light and dark from the same semantic names; system preference by default with an explicit override; no flash of the wrong theme on first paint.
- **Primitives per `design/specs/components/`:** Button, Input, MoneyInput, Select, DatePicker, Checkbox/Switch, Badge (status, domain-token driven), Card, Table/List, Modal/Sheet, Toast, Skeleton, EmptyState, FormField, PageHeader — anatomy, variants, states, and accessibility exactly as specified, plus the `ResponseErrorJson` rendering contract.
- **`/styleguide`:** renders every token and every component state in both themes. Development-only or access-gated in production — decide in-phase.
- **First Impeccable pass** across the primitives, with any out-of-system suggestion returned to design.

**Precondition:** Web M1; Design M2 (tokens) for the adapter and themes; Design M3 (component contract) for the primitives.

### Plan, decisions and boundaries (written before code, 2026-10-22)

Inputs read: tokens and their README (all eight files), the 25-spec component index and every spec, copy and formatting contracts, the shell blueprint and the Claude implementation handoff and measurements, in the committed design snapshot (markers v57). The scope grew with Design M3: the index has 25 families (the 15 above plus SummaryStrip, DetailList, FilterBar, Pagination, Menu, Tabs, Disclosure, Stepper, Notice and SaveStatus), and M3 builds all of them.

- **Tailwind 4 has no JS preset.** The adapter is `src/theme/token-adapter.ts` (pure TS, erasable syntax only). At build time a PostCSS plugin (`tooling/token-css.mjs`, listed before Tailwind's) replaces the single `@loto-tokens;` marker in `globals.css` with the generated CSS: theme variable blocks, an `@theme inline` block naming semantic/domain tokens only, and `@utility` roles. Raw values therefore never exist in a source CSS file (the CSS gate stays exemption-free); they exist only in the adapter's input JSON and in build output. A names-only `src/theme/tokens.generated.ts` (no values) types components and the gallery; `lint` fails on drift.
- **Shared/core boundary.** `@loto/core` is empty (Shared M3: native formatter strategy unmeasured). Formatting stays out of Web: MoneyInput, DatePicker and the masked-identifier Input take a narrow **presentation port** (`src/components/ui/format-port.ts`) with no production fallback; Badge takes its pt-BR label from the caller. Tests use explicit doubles; the gallery uses labelled fixture tables of reference strings, not a formatter.
- **Theme preference** is a non-secret device cookie (`__Host-loto-theme`: `light`/`dark`/`system`), read by the server render to set `data-theme-preference` on `<html>` before first paint; Sistema resolves through CSS `prefers-color-scheme`, so no script decides the first paint. It is never cleared with the session.
- **`/styleguide`** is compiled only in development or with `LOTO_WEB_STYLEGUIDE=1` (`page.styleguide.tsx`, like the e2e fixtures): an ordinary production build contains no gallery route at all.
- **Impeccable** is not installed on this machine (no CLI, package, plugin or skill). No guessed package or remote script is run; Phase 6 does a manual contract-based refinement and records the named-tool pass as not executed.

### Phase 1 — Token adapter and enforcement

- [x] **1.1** The adapter loads exactly the eight files, each with its one expected top-level group, ignoring `$` metadata; it rejects malformed JSON, missing/extra files, bad keys, embedded or broken references, references to groups, cycles, literals in the semantic/domain layers, cross-theme references, theme asymmetry and non-color files reaching color except through a semantic token — each with a named error.
- [x] **1.2** Units map as the README says: type, spacing, sizes and radii px → rem; breakpoints → em; letter spacing em; shadows px with their theme color; motion ms and `cubic-bezier`; layers integers; backdrop opacity per theme; `tabular-lining` → `tabular-nums lining-nums`.
- [x] **1.3** Generated CSS exposes **only** semantic and domain colors (light under `:root`/`light`, dark under `dark`, Sistema through `prefers-color-scheme`), reduced-motion swaps, and Tailwind 4 theme names; Tailwind's default palettes and scales are cleared. No primitive name or value is reachable from app code.
- [x] **1.4** The lint gate also rejects primitive references — token paths, `--…primitive…` variables and palette-ramp classes (`bg-blue-600`, `text-red-700`, …) — in app TS/TSX, CSS and class strings, with negative fixtures; the only exemption stays `src/theme/token-adapter.ts`. Contrast and thresholds stay with the design gate, untouched.

### Phase 2 — Themes and foundation

- [x] **2.1** Claro / Escuro / Sistema, Sistema by default; the explicit choice persists on the device only and syncs across tabs; logout and branch changes never touch it.
- [x] **2.2** First paint is right in server rendering and hydration: the server writes the preference attribute; a system change re-themes live with no reload; no wrong-theme flash and no hydration mismatch.
- [x] **2.3** Foundation: base typography (system stack), focus ring (`sem.focus.ring`, 2px outline/2px offset), selection, `color-scheme`, skip-link layer, tabular money, reduced motion and rem/em scaling; the M1/M2 placeholder pages use tokens only.

### Phase 3 — Input components

- [x] **3.1** Button (primary, CTA, secondary, text/link, danger outline, danger solid; default/small; loading; disabled-but-focusable with reason) and real-link variant.
- [x] **3.2** FormField (stacked, grid, fieldset; helper, inline error, optional marker, read-only reason, unsaved marker) with correct label/description/`aria-invalid` wiring and error-summary focus contract.
- [x] **3.3** Input: text, e-mail, password (Mostrar/Ocultar senha, correct autocomplete), textarea with counter, search with clear and polite count; masked identifier through the port only.
- [x] **3.4** MoneyInput presentation/control contract: blank ≠ zero, digits-only state, right-to-left cents entry and paste through the port, `R$` adornment hidden from AT, numeric keypad, row actions outside the field, read-only amount. **Wiring to `@loto/core` is criterion 7.4.**
- [x] **3.5** Select: native, listbox (combobox pattern), searchable (local over a complete list), no-default; loading/failed/empty options; out-of-options and inactive markers.
- [x] **3.6** DatePicker: date text field plus calendar dialog grid (keyboard), range, day stepper, month, time; calendar values stay `YYYY-MM-DD` strings (no `Date`), today only from the branch clock prop; display names through the port.
- [x] **3.7** Checkbox (incl. indeterminate), Radio group with no default, Switch (immediate device preferences only).

### Phase 4 — Data and layout components

- [x] **4.1** Badge: every domain group and value from the tokens, exhaustively typed against the generated API enums; unknown values neutral; provenance, feedback and mode variants.
- [x] **4.2** Card (section, next action, checklist, sheet), SummaryStrip (totals, explanatory, signed, unavailable), DetailList (identity, provenance, restriction).
- [x] **4.3** Table/List: semantic table with caption and scoped headers, labelled scroll region, whole-row pointer target that ignores text selection and nested controls, explicit row link, grouped list, selection, loading/empty/error/updating.
- [x] **4.4** FilterBar (apply-on-submit, scope summary, Limpar filtros), Pagination (envelope-driven, range text, `aria-current`), PageHeader (breadcrumb / Voltar para, h1 focus on entry, wrapping actions). Navigation props take real hrefs from the app; no permission or total is invented.

### Phase 5 — Overlays, navigation and feedback

- [x] **5.1** Modal/Sheet on the native `<dialog>` top layer: dialog, confirmation, drawer, bottom sheet; focus first-meaningful/contain/return, Escape/backdrop/close through one path, busy not dismissible, inert background, scroll lock; one level, popovers above.
- [x] **5.2** Menu (menu button pattern, roving focus, type-ahead, mode `menuitemradio`, unavailable focusable with reason), Tabs (tabs pattern and segmented radio group), Disclosure, Stepper (confirmed statuses only).
- [x] **5.3** Notice (kinds, error summary with field links, verbatim `ErrorMessages` in order, uncertain result, no-body fallback, assertive/polite), Toast (success only, ≥5 s, pause on hover/focus, one at a time), SaveStatus (every state; real timestamps passed in), Skeleton (busy region, reduced motion) and EmptyState (four kinds).

### Phase 6 — Running `/styleguide` and refinement

- [x] **6.1** Development-only gallery rendering all 25 families with their variants and states, every exposed token in both themes, and keyboard/touch/375px/enlarged-text/reduced-motion/nested-overlay examples; fixture data and controlled scenarios are labelled; no request and no financial mutation.
- [x] **6.2** Refinement pass against the specs and the Claude handoff measurements, with the token vocabulary; any out-of-system suggestion is returned to design. Named-tool (Impeccable) execution recorded as not performed.

### Phase 7 — Integration, tests and close-out

- [x] **7.1** Vitest/Testing Library: adapter resolution and every rejection, the lint negatives, theme, and each family's variants, states, focus and keyboard behavior.
- [x] **7.2** Playwright (no API needed): gallery in both themes, first paint/reload/system change, 375px, 200% text, reduced motion, dialog/menu/tabs/listbox/calendar keyboard flows, nested overlays, row link versus nested actions, plus an automated accessibility scan as a supplement.
- [x] **7.3** Docs: consumption rules, commands and evidence in `web/AGENTS.md` and below; build/bundle checks green.
- [x] **7.4** MoneyInput, DatePicker and masked-identifier wiring to the `@loto/core` formatters and the spoken money value; Badge labels from core's maps. _(Implemented 2026-10-26 over Shared M3; see the criterion map below.)_

### M3 criterion map, verification and status

**Status:** Implementation of 1.1–7.4 is complete. M3 is independently accepted as the prerequisite consumed by M4 (2026-10-28). Spoken screen-reader and physical-touch evidence remains pending. Component and core-wiring regressions live in `test/unit/ui/review-round-1.test.tsx`, `review-round-2.test.tsx` and the styleguide suite.

| Criteria | Artifact                                                                                                                                                                                            | Meaningful check                                                                                                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1–1.3  | `src/theme/token-adapter.ts`, `tooling/token-css.mjs` (PostCSS, before Tailwind), `src/app/globals.css` marker, `src/theme/tokens.generated.ts` (names only; `generate:tokens`, `lint` drift check) | Vitest against the committed tokens (both themes, references followed, every enum value, units, cleared Tailwind defaults, no primitive in output) and 16 rejection cases on disposable copies; built CSS inspected                                  |
| 1.4      | `tooling/colors.mjs` (`hasPrimitiveReference`), `tooling/check-css.mjs`                                                                                                                             | Ramp classes, `color.primitive.*`, primitive/palette CSS variables, `@apply`, `@theme`, selectors fail; semantic/domain names and copy pass; root-resolved `var(--color-…)` banned in `src/`                                                         |
| 2.1–2.3  | `src/theme/theme.ts`, `theme-provider.tsx`, `theme-control.tsx`, `src/app/layout.tsx`, `globals.css`, `[data-theme-scope]` blocks                                                                   | jsdom: default Sistema, cookie attributes; Chrome: live system change, correct first HTML with JavaScript disabled, Escuro persists and reaches a second tab                                                                                         |
| 3.1–3.7  | `src/components/ui/{button,form-field,input,money-input,select,date-picker,calendar,choice,format-port}.tsx`                                                                                        | Field context only adds disabled/required/invalid; disabled or read-only composites never open or emit; MoneyInput blank≠zero, digit/paste semantics and spoken value; combobox/searchable keyboard; calendar math without `Date`; Chrome keystrokes |
| 4.1–4.4  | `badge`, `card`, `summary-strip`, `detail-list`, `table`, `filter-bar`, `pagination`, `page-header`                                                                                                 | Enum ↔ token exhaustiveness, unknown neutral; unavailable figure never zero; row click vs nested control vs text selection; envelope-driven pagination; h1 focus                                                                                     |
| 5.1–5.3  | `dialog`, `popover`, `menu`, `tabs`, `disclosure`, `stepper`, `notice`, `toast`, `save-status`, `skeleton`, `empty-state`                                                                           | Focus in/return, one dismissal path, busy blocks; pickers inside a dialog use the popover layer (one `dialog:modal`); toast unread time per message id; verbatim messages in order                                                                   |
| 6.1–6.2  | `src/app/styleguide/*` (development or `LOTO_WEB_STYLEGUIDE=1` only)                                                                                                                                | All 25 families and token categories in both themes, 375 px, 200% zoom, reduced motion; manual refinement pass. **Impeccable was not executed** (not installed)                                                                                      |
| 7.1–7.3  | tests, `test:styleguide`, docs                                                                                                                                                                      | Commands below                                                                                                                                                                                                                                       |
| 7.4      | `src/lib/core-format.ts` (`coreFormat` port for all 13 callbacks), calendar re-exports from core, `AuditInstant`/`useDeviceTimeZone`, gallery **Formatação** section                                | `core-wiring.test.tsx`; `e2e-styleguide/core-format.spec.ts`; Chrome SSR/hydration with explicit and device zones                                                                                                                                    |

**Verification baseline (2026-10-27):** frozen install, recursive typecheck/lint/format; Shared api 103 + core 292, Web 9 tooling + 246 Vitest; production build with bundle check (no `/styleguide` or `/e2e` route, no API URL, cookie names or gallery text in client assets); `test:styleguide` 31/31 with axe-core 4.14.0 WCAG A/AA clean in Claro and Escuro; real-stack `test:e2e` 20/20 on a disposable stack (last run after the first 7.4 corrections; the later IdentifierInput-only change is not used by any e2e flow).

**Not covered / open.** No real screen-reader or physical-touch pass; only Chrome; the browser default-font-size setting was not emulated (200% zoom and a doubled root size were). The indeterminate checkbox carries `aria-checked="mixed"` before hydration (inherent to the native control). The restricted-arithmetic demonstration is gallery-only until Design 4.9.7. Alphanumeric CNPJ stays verbatim and fails validation (Shared M3 open item). Cross-area suggestions for design, not acted on: the Badge spec could describe scoped (pinned-theme) regions, and the shell route map could show the `/f/{branchId}` prefix.
---

## Milestone 4 — Entry & Navigation Shell

**Goal:** The first product screens and the frame every later screen lives in: Login, Branch picker / session, and the navigation shell with the **Gestão ↔ Meu turno** mode switch, Switch branch, and role-based home resolution.

**Scope boundary / key behaviors:**

- Implements `screens.md` → _Navigation & information architecture_ verbatim: home resolution by role, `GET /operator/self-context` deciding only whether Meu turno is offered, the one-shot mode switch, the full-page setup explanation for an unlinked Manager/Admin, Switch branch clearing all branch-scoped state, and the route guard that never gates Open day / Close day / Fix & resubmit behind an operator link in Gestão.
- The single-branch auto-open and the zero-branch empty state on Branch picker.
- Login and Branch picker carry gaps C and N (map); M4 owns the core session menu, mode/branch actions and real logout. Recovery, invitation, Google and account feature content remain Web M11.
- Home destinations render as placeholders until their feature milestones land.

**Precondition:** Web M2 + M3, Shared M3, and the Design M4 shell blueprint.

### Phase 1 — Inventory and verification plan

- [x] **1.1** Reconcile the exhaustive catalog ownership/entry/return map with the typed destination registry and current M2 guards; preserve later feature ownership.
- [x] **1.2** Complete source/contract/reference inspection and map every state below to unit, browser and real-stack coverage before integration acceptance.

| Surface / scope              | Required states and artifact boundary                                                                                                                              | Verification                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `/entrar`, root gate         | Password login, generic 401, verbatim 429/manual retry, pending suppression, uncertain result/manual retry; root resolves real authority                           | Entry unit tests plus actual password login in owned API stack; no credentials/storage/log/URL leaks               |
| `/filiais`                   | Zero/setup, single/BFF auto-open once, multiple full-row choices, failed/revoked branch, same-identity X intent versus Y choice; profile flags from identity API   | Real memberships, keyboard/click, request-count and before-read assertions                                         |
| `/f/{branchId}` frame        | Role home; blue sidebar, sticky context, PageHeader, compact drawer, live branch clock and role; no branch data on identity authority                              | SSR/direct entry, malformed/foreign ids, reload, both themes/system and selected Claude reference comparison       |
| Session menu                 | Caller context; linked Manager/Admin modes, Member no mode group; multi-branch switch, profile/password/platform gates, real logout and retained-work confirmation | Keyboard/focus, real profile flags, uncertain revocation, shared identity replacement/logout                       |
| Gestão destinations          | Queue/approval M7; nine reports M8; point management M9; operators, assignment, accounts, categories/types, products, holidays, settings, members M10              | Exhaustive registry and direct-entry permissions; intentional placeholders distinct from 403/404                   |
| Meu turno destinations       | Today/open/close/correction M5; Member-only Ponto and own summaries M9; unlinked/empty-account explanations                                                        | Full Member/Manager/Admin × link/account matrix; Gestão close exceptions; self-context reread boundaries           |
| Shared journeys              | Transactions/create/edit/cheque plan and client statement/payment M6; Clients M10; preserve incoming mode and nested source/fallback                               | Origin/filter/section/scroll/focus restoration with fresh permission/resource checks, no mutation replay           |
| Identity/capability/global   | Account/password, recovery/reset/invitation, Plataforma and guided employees remain M11                                                                            | Truthful availability, fresh authority, capability hygiene; no pretend provider/request                            |
| Authority/recovery           | Session recreation/foreground/Meu turno/mode/link-error rereads; role reduction, link loss, fetch failure, offline, day rollover                                   | Pause dispatch; detach late scope results; verbatim errors; status rail priority/max two; input remains isolated   |
| Tab/navigation storage       | X/Y and X/X, same-tab history/reload, copied state validation, branch-switch reset, email-partitioned durable input                                                | One browser identity/two pages; corrupt state, old intent/write token; no secrets/ETags/passwords in navigation    |
| Accessibility/responsiveness | Desktop/tablet/375px, 200%/enlarged text, long labels, keyboard drawer/menu, Escape/backdrop/return, skip link, reduced motion                                     | Browser screenshots and axe; spoken/physical evidence only if actually executed                                    |
| Prerequisites/production     | M2 real-stack; M3 field inheritance, readonly/disabled composites, toast, nested 375px pickers, calendar bounds/reselection, progressive deletion                  | Existing suites plus workspace gates, ordinary build/bundle exclusions, API generation and doc/design/token checks |

### Phase 2 — Login and Branch picker

- [x] **2.1** Password entry and root gate integration: `src/components/entry/password-login.tsx`; recovery/provider/account business content remains M11.
- [x] **2.2** Deliver zero/one/many membership picker, account context, failed selection refresh and correctly bound resume through existing M2 commands.

### Phase 3 — Frame and session menu

- [x] **3.1** Deliver responsive themed shell, server-owned context, exhaustive semantic navigation and accessible drawer/menu.
- [x] **3.2** Deliver real sign-out, retained-work safety and prioritized status rail.

### Phase 4 — Route and self-context policy

- [x] **4.1** Deliver exhaustive typed registry, SSR/client guards, role homes and protected future-feature placeholders.
- [x] **4.2** Deliver live role/link/account handling and every specified reread boundary, preserving Gestão close exceptions.

### Phase 5 — Tab context and returns

- [x] **5.1** Integrate tab-only branch switch teardown and validated mode/history restoration with M2 scopes.
- [x] **5.2** Verify nested future blocker returns, isolated input and no restored mutation/precondition replay.

### Phase 6 — Integrated verification

- [x] **6.1** Execute owned real-stack role/membership/change fixtures and supported browser/state/accessibility checks; unavailable manual tools and the M3 browser gate remain explicit below.
- [x] **6.2** Run workspace gates, API generation, doc/design/token checks, M2/M3 regressions and ordinary production bundle exclusions.

### Phase 7 — Finish and acceptance

- [x] **7.1** Complete all in-scope implementation and concise restart documentation.
- [ ] **7.2** Obtain the owning independent reviewer's M3 prerequisite disposition and M4 acceptance after corrections. Implementer checks do not satisfy this gate. M3 prerequisite accepted 2026-10-28. No M4 disposition is recorded.

**Current status (2026-10-28):** Implementation is present for Phases 1–6 and 7.1; M4 independent acceptance remains pending at 7.2. Base commit remains `main` at `7b6473ce7a2054ac69b1e12eb56d48b12834bc8d`; the M4 worktree is uncommitted, with no branch/worktree changes or commits.

**Artifact pointers:** `src/components/entry/` owns the password form, membership picker and M11 availability destinations; `src/components/shell/` owns the frame and account menu. `src/lib/destinations.ts` is the catalog registry; the proxy and branch page both constrain direct entries. `navigation-state.ts` / `scoped-navigation.ts` hold non-secret tab/history candidates; durable financial input stays in M2's email/branch partitions. Scope-exit events cancel prepared operations and detach query results before navigation, without ending another tab's branch.

**Verification (2026-10-28):** workspace typecheck/lint/format and 928 tests passed (API 103, core 296, Web 9 tooling + 334 unit, Mobile 30 tooling + 156 Jest). Ordinary production build/bundle checks pass; styleguide browser suite passes 31/31; real-API browser suite passes 43/43. Coverage includes the role/link matrix, optional shell-read failures, shared-route link loss, mode/reload/back behavior, role-change explanation, 401/429 and uncertain login, refused logout preserving prepared work, two-tab isolation, open-drawer contrast, navigation order and 375px entry screens with doubled text. API generation matches 287 files; v58 doc sync and 34 negative scenarios pass; design coverage is 45/45 and contrast passes all 1,164 pairs. Chrome captures and raw results remain outside Git.

**Real gates / limits:** ordinary production build/bundle checks and the M3 styleguide browser suite pass; the earlier port-bind blocker is resolved. M3 prerequisite acceptance for M4 is recorded; M4 independent recheck remains open. No spoken screen-reader, physical-touch or Impeccable run is claimed. Resource-origin restoration is refused until a feature owner can re-read that resource; shell navigation never restores write preconditions or submits input. Unavailable browser storage uses safe catalog fallbacks. Navigation uses opaque UserId keys; durable input retains M2's email-hash partitions. M2's single-instance hosting boundary remains. Broader Design 4.8.4 acceptance, Mobile M3 separate acceptance, server M9.6 1.3 and unrelated report/provider/native/release gates remain unchanged.

**Local example:** `pnpm --filter @loto/web e2e:stack start` builds the same disposable harness and prints its `/entrar` origin plus a private `state.json` containing the fake users. `e2e:stack stop <state.json>` stops only its recorded resources. Do not copy that file or raw captures into Git. The helper uses Mailpit and an owned database; it sends no real messages.

**Next actionable step:** obtain the designated reviewer's M4 recheck in chat. No independent approval is implied by checked implementation criteria.

---

## Milestone 5 — Operator Day

**Execution status (2026-11-15): implemented for local review; independent acceptance pending.** M5–M7 are one operational delivery. The final-source gate is `pnpm --filter @loto/web test:operational-proof`; its private `summary.json` must have `complete: true` and an actual zero runner exit. The current owned URLs, credential location and proof directory belong to the private owner handoff, not Git.

### Completion criteria

- [x] **1.1** Blind count, arithmetic acceptance, signed report, changed fees, retained rows/AA whole-count guard, guarded autosave and correction. Sources: `src/components/operations/session-close.tsx`, `count-model.ts`; W03/W05/W13/W17.
- [x] **1.2** Workstation and P1–P7 reads, opening/atomic first operation, separate cashboxes, custody/contest/return and validated origins. Sources: `operator-day.tsx`, `session-custody.tsx`, `operational-navigation.tsx`; W01–W04/W06/W15.
- [x] **1.3** Executable browser manifest, owned stack, production build/route probe and fresh demo workflow. Sources: `e2e/operations*.spec.ts`, `operational-manifest.json`, `tooling/operational-proof.mjs`; [run guide](local-operations.md).

**Verification:** typecheck, lint, formatting, unit/component tests, the real regression + operational browser suites, source/build/contract validator and ordinary production session→count→review proof. The private runner records actual commands, exits, assertions, captures and persisted API checks. A missing or failed group prevents delivery. **Acceptance limits:** canonical v68/design v67 semantic reconciliation, independent review and spoken/physical-device acceptance remain pending. **Next action:** review the final-source proof and exercise the fresh local demo.

**Goal:** The operator's working day: **Operator Day Cockpit** (spine), **Open day**, **Close day**, and **Fix & resubmit** — dual-mode, own work in Meu turno and exceptions entered from Gestão.

**Scope boundary / key behaviors:**

- Workstation-first opening: one terminal binds automatically, several ask once per device and branch-local day, and the multi-terminal strip keeps other open closes visible.
- Close day consumes the review context, keeps the result blind until server Conferir, autosaves today's plain Draft, retains unsaved device input and routes Draft blockers with a validated return path.
- The cockpit's setup-needed states for an unlinked Member and for a link without a usable account; **Solicitar vínculo** waits for gap V (Web M11).
- The shipped API supplies linked fiado movements and dated correction events. Gap AA still blocks editing/saving a whole count with retained retired-product values; those rows remain visible and are never trimmed from a write.

**Precondition:** Web M4 and the Design M4 day-close blueprints. The cockpit's "record a transaction" entry links into Web M6.

**Flow-alignment plan — Batch B (server M9.6; Design 4.9.2–4.9.7):** sessions on shared and separate cashboxes; **inline opening** (_Conferir abertura e iniciar_ committed atomically with the first operation; _Abertura diferente_; explicit zero opening); **blind count** — values entered, **Conferir**, then the calculation; **Recontar**; outdated and unconfirmed states; the extra confirmation only when the ledger changed before submit; autosave that never reveals the difference — replacing the live `variance-preview` behavior above; the three close-form fields (_Relatório do terminal_, signed; _Tarifa Bolão_; _Tarifa Especial_); **Passar o caixa** and the incoming acknowledgment with the handover discrepancy; the restricted arithmetic money input (from `@loto/core`, server M9.6 Phase 8). **Demonstration:** seeded journeys — a single-person day, a matching handover, Abertura diferente, separate cashboxes, a ledger change between Conferir and submit — each with cash and card/PIX sales, fiado with a cash and a PIX repayment, a cofre deposit, an expense and a small difference, running against the real API.

---

## Milestone 6 — Transactions Ledger

**Execution status (2026-11-15): implemented for local review; independent acceptance pending.** Uses the same final-source evidence gate and owned demo as M5.

### Completion criteria

- [x] **1.1** Ledger/create/detail, explicit Draft/finalize, server preview, guarded edits, retained intent/receipt and count→Draft resolver→count→queue. Sources: `transaction-ledger.tsx`, `operation-feedback.tsx`; W03/W06/W07/W15.
- [x] **1.2** Fiado FIFO and signed credit, explicit payment method, protected cofre pair, accepted cheque schedule and whole-cheque lifecycle with locked occurrence/open posting. Sources: `client-statement.tsx`, `cheque-plan.tsx`, `receivable-detail.tsx`; W08/W09.
- [x] **1.3** Configured providers, partial card/PIX/MarketPlace settlement, fee evidence, stale-all refusal, exact receipts, recolhimento and observed bank movement. Sources: `banking-workspace.tsx`, `claim-picker.tsx`, `bank-receipt.tsx`; W10.
- [x] **1.4** Reproducible final-source browser/production/demo workflow: [local operations](local-operations.md). Missing discovery lists, OFX and full reports retain their specific API/M8 boundaries.

**Compatible server correction:** cheque-plan preview/create validate the first due date against the branch clock. A committed original plan intent is replayed before fresh-day validation so midnight recovery returns its original receipt. DTOs/OpenAPI are unchanged; export/generation drift and affected server regressions are required verification.

**Goal:** **Transaction — Create (fast entry)** and **Transaction — Edit (correction / audit)** (spines), Transactions list, Installment (pre-dated cheque) plan, Client statement, and Receber pagamento.

**Scope boundary / key behaviors:**

- Fast entry: type-driven form, automatic non-blocking impact preview, idempotent create, Draft save, and the separate finalize action.
- Edit limited to the contract's editable fields, with the full impact preview, `If-Match` concurrency, and the installment confirm-and-cancel flow.
- Member scope follows linked accounts (`mine` default in Meu turno); return targets follow the route-ownership table, including the three Draft-blocker origins.
- The shipped API supports fiado, paired accounts, type filters and atomic **Finalizar plano**. `PaidAt` is not an editable field. Full OFX and report work remains Web M8.

**Precondition:** Web M5 (Terminal activity needs an open close) and the Design M4 ledger blueprints.

**Flow-alignment plan.** _Batch B (server M9.6; Design 4.9.6):_ the fiado sale writes its cashbox movement automatically — the counted-stock choice disappears; repayment method without default (Dinheiro, PIX, configured others); **Depósito Dinheiro** as the two-leg cofre transfer; operations started without an active session go through the inline opening. _Batch C (server M9.7; Design 4.9.9–4.9.10):_ cheque custody into the cofre, batch **Depositar**, **Cheque devolvido** → **Reapresentar** / **Converter em fiado**, card settlement batches and **Recolhimento**, with occurrence versus posting dates explained.

---

## Milestone 7 — Manager Work Queue & Approvals

**Execution status (2026-11-15): implemented for local review; independent acceptance pending.** Decisions consume the server's allowed actions and immutable submitted attempt; mode never grants authority.

### Completion criteria

- [x] **1.1** Queue/backlog/fixed groups, complete session paging, independent auxiliary failures, signed precise means, editable pt-BR date and stable selected day and person-scoped shortage/overage sources. Source: `manager-queue.tsx`; W11/W15.
- [x] **1.2** Exact atomic approval batch, duties refusal/sole-manager reason, retained queue-hosted forms/receipts during refresh, current attribution and locked-source append-only adjustment history. Sources: `session-batch.tsx`, `opening-responsibility.tsx`; W12/W14.
- [x] **1.3** Reject→correction→resubmit→approve, guarded reopen, original-intent recovery, receipt retention, renewal and role-loss fences. Sources: `session-close.tsx`, `operation-feedback.tsx`; W13/W16.
- [x] **1.4** Full W01–W18 proof, ordinary production probes and owned demo workflow are defined in [local operations](local-operations.md). Independent acceptance is separate from a green local proof.

**Goal:** **Manager Work Queue** (spine, exception-first) and **Daily-close approval** (spine, comparison framing).

**Scope boundary / key behaviors:**

- Work Queue uses `GET /report/manager-queue`: fixed group order, earlier-days backlog with **Ver dia mais antigo**, branch-clock today and status-routed links into close flows and the Draft-filtered ledger. Lock/reconciliation and link-request reads remain separate.
- Approval shows opening → closing → variance from the review context, approve / reject with reason, and returns to its origin.
- Recorder, submitter and custodian remain separate. Link-request reads are supported; individual setup/resolution actions keep the truthful Web M11 boundary.

**Precondition:** Web M5 and M6 (the flows the queue routes into) and the Design M4 queue/approval blueprints.

**Flow-alignment plan — Batch B (server M9.6 Phases 2, 4, 5; Design 4.9.5):** review per session — sessions side by side, never summed counts; **Aprovar dia do caixa** applying every check to each session; **Aprovar como único gestor** (reason, audited); handover discrepancies — unattributed until the manager attributes them (outgoing, incoming or neither, with a reason) — open custody and the Conferir history in the queue and on approval.

---

## Milestone 8 — Reports & Month Lock

**Execution status (2026-12-12): Complete for the local environment.** Reports read server aggregates only. Every write is an explicit, guarded command that recovers its original intent and never replays.

### Completion criteria

- [x] **1.1** Six reports with real paging, cutoffs and drill-downs that return to the same report. Monthly reconciliation lists blockers with resolvers and has an explicit lock that opens only after fresh successful readiness and settings reads and closes if either fails or changes; a current or future month is refused and an unknown lock result is read back. Report figures a double cannot hold (such as whole-filter cash-variance totals and means above the per-entry cap, on the report and the Dashboard) show the server's own decimal text for that response field. Sources: `ledger-reports.tsx`, `month-close.tsx`; B02–B07.
- [x] **1.2** Dashboard, Upcoming settlements and the Monthly financial report, with sections, source links and stale-on-failure; operator activity opens the operator summary (`/gestao/operadores/:id/transacoes`). Type classification is stated as Web M10, not linked. Sources: `overview.tsx`, `period-reports.tsx`, `operator-summary.tsx`; B08.
- [x] **1.3** Financial result by class (frozen class, unknown fee, pending classification, late recognition) and personal differences (attribution, threshold, late adjustment, no payroll effect). Source: `financial-result.tsx`; B09–B10.
- [x] **1.4** OFX statement verification: binding, import without movements, duplicate, encodings, refusals, proposals, explicit all-or-nothing confirmation and stale refusal; an import of another account or binding is not actionable, a refused confirmation needs an explicit new proposal, and a failed required read blocks confirmation until a successful one. Source: `statement-verification.tsx`; B11–B14.
- [x] **1.5** Employee statement covering pay (locked originals corrected in the open month), commission (explicit registration and reconcile; a publication divergence links to the session view that can resubmit it), configuration, hour bank (names the employee and activity status in its header independently of the full statement, and blocks entries behind a retryable error when nobody can be identified; returns to the same cutoff and page), special draws (official fees listed and first allocated from the statement against their current revision; an earlier period or cutoff shows the fee as published then, and a zero fee counts as official only once its session was submitted by that cutoff; negative unallocated values explained by their original publication) and server print preview. Confirmed receipts stay outside the editors. Sources: `employee-statement.tsx`, `hour-bank.tsx`, `special-draws.tsx`; B15–B17.
- [x] **1.6** Renewal, lost-response recovery and authority fences; keyboard, 375px, 200% text, both themes, reduced motion and axe; shell entries and the W01–W18 regression. B18–B20; [local reports](local-reports.md).
- [x] **1.7** Remaining matrix scenarios, each driven in the browser and checked through the API: a deactivated cashbox's ledger (B02); a cheque plan through deposit, return, re-presentation and conversion from the report (B04); a failed variance read shown as unknown, and a failed refresh shown as out of date, which every report now states with a retry (B05); a response that arrives after a branch switch (B18).
- [x] **1.8** Canonical v68 and the design docs reconciled, with both design markers at v68; independently accepted 2026-12-12.

**Design conformance (added 2026-12-10, before the final proof).** Bring the M8 screens in line with `design/specs/screens/`, `design/specs/components/` and `design/references/`. Behaviour, API use, BFF, writes, idempotency, recovery, accessible names and test IDs do not change; only composition and presentation.

- [x] **1.9** Shared pieces first: the frame renders one PageHeader whose context, status and actions each screen fills through `ScreenHeader` (portals, so they stay in the screen's own tree) and whose origin a validated operational return supplies through `useScreenOrigin`; the frame's fallback context no longer repeats branch, role or mode. The return link under the header is gone: the origin chain is the breadcrumb on wide layouts and **Voltar para {origem}** on compact, followed through the same recorded navigation. Report loading is a skeleton strip and rows; the queue and receipt load as skeletons. Lock dates read **Data de bloqueio dd/mm/aaaa** or **Nunca bloqueado** through one `lockDateText`. Sources: `shell/screen-header.tsx`, `application-frame.tsx`, `operational-navigation.tsx`, `ui/page-header.tsx`, `lib/lock-date.ts`, `report-kit.tsx`, `manager-queue.tsx`.
- [x] **1.10** Every M8 screen names its own scope in the header (period and position, account, month lock state, queue day and lock date, receipt account and status); report filters are FilterBar (compact sheet below `breakpoint.medium`), aggregates are SummaryStrip, tables are the ui Table with a sticky trailing action column, paging is Pagination, the Dashboard clock and the receipt facts are DetailList, the fiado balance switch is Tabs and the employee list is a GroupedList. Below `breakpoint.medium` report tables become grouped rows: each row a block with every cell labelled by its column header and the action last. Every queue group is a table at `breakpoint.wide` and grouped rows below it, with its status badges, sent time, blocker month and ordering note; link requests and personal differences page through Pagination, and the header carries the DayStepper and a secondary **Dashboard** link. Each report's filter line names every applied value, with **padrão** for the defaults, and **Limpar filtros** returns to them. Hour Bank returns to the statement only through the header origin and names the employee in its header. Banking controls keep the two-column form measure, and a cold route loads as a header-and-rows skeleton. The strip wraps by figure width, so enlarged text gives fewer columns instead of broken figures. No raw `<table>` remains outside `components/ui`.
- [x] **1.11** One primary per region: report apply is primary only while the filter is dirty; month navigation, refresh, retry, the queue day stepper and the banking/receipt/batch secondary actions carry explicit secondary or text variants; queue blockers read their pt-BR labels.
- [x] **1.12** Form width: command forms on M8 screens and the banking workspace are capped at two form columns (`formMeasure`: 2 × `spacing.form.column-min` + gap) and filter fields use FormGrid; report tables keep the content width. Sidebar items stay text only: `shell-and-identity.md` defines label, fill and marker and no item icons; the reference images are illustrative.
- [x] **1.13** Updated E2E assertions: return links through the header breadcrumb (`Você está em`) by name or exact origin href, and the foreign-origin check as no breadcrumb link to that record; report paging through the Pagination range (`1–25 de 30`); loading through `aria-busy` instead of **Carregando…** text; the queue day through the header's long date; the shell mode through the top-bar mode badge; the Hour Bank return through the compact header origin, with one visible return at 375 px. Report filters read their first values from the router's search params, so a client-side return reopens the same filtered report; B02 covers the compact header return with its rows and focus. The full report proof passes with W01–W18, W17–W18 and B19 included, and the verifier rejects tampered evidence. Screenshot review: 20 screens at 375, 900 and 1440 px in light and dark plus 200% text at 1440 (140 private captures outside Git). Chrome's own 200% zoom in a 1440 px window is checked on every report, the employee statement, Hour Bank, operator summary, banking, the bank receipt and the queue (B19). Later assertion changes: the queue's mean compared with the server's own decimal text, its month in the blockers heading, the shortage alert read as a table row, and the returned report scope read in the header now that the filter line states the applied values; the special-fee screens read by the design's terms (**Cadastrar sorteio**, **Distribuir tarifa**, **Corrigir distribuição**, **Sem distribuição**).

**Remaining design deviations.** M8: the monthly report's nine-column terminal table still scrolls inside its region at 1440 px. M4–M7 deviations tracked for the Part 2 design pass:

| Screen / file | Blueprint deviations (audited & closed 2026-12-14) |
| --- | --- |
| `password-login.tsx`, `account-menu.tsx`, `application-frame.tsx` | Closed: explicit `variant` on every button/link (`primary`/`secondary`/`danger`/`text`). |
| `operator-day.tsx` (`/turno/hoje`, `/fechamentos/abrir`) | Closed: `ScreenHeader` scope (date + terminal), `Card variant="next-action"`, two-column wide layout with compact reading/Tab order (`Próximo passo` → `Outros caixas abertos` → `Ponto` → `Transações de hoje` → `Meus números`), ruled sections, `LoadingRegion`/`Skeleton`, explicit button variants. |
| `session-close.tsx` (`/fechamentos/:id`, `/correcao`, `/gestao/conferencia/:id`) | Closed: `ScreenHeader` scope + status badge + approval actions in header, `DetailList` identities, `SummaryStrip` conference totals, `Table` for product counts at `>= medium` (stacked rows on compact), `LoadingRegion`/`Skeleton`, explicit button variants (one primary per region). |
| `session-custody.tsx`, `session-ledger.tsx`, `opening-responsibility.tsx` | Closed: explicit button variants, ruled rows with `StatusBadge`/`GeneratedMarker`, `LoadingRegion`/`Skeleton`. |
| `transaction-ledger.tsx` (`/transacoes`, `/nova`, `/:id`) | Closed: `ScreenHeader` scope + actions, `FilterBar` with full applied scope (period, account, type, status, operator, client, mine, page size, with `padrão` on defaults) + `Limpar filtros`, `Table` at `>= medium` (grouped rows on compact), `Pagination`, `DetailList` fixed facts, `LoadingRegion`/`Skeleton`, explicit button variants. |
| `cheque-plan.tsx` (`/transacoes/cheque-pre-datado/novo`, `/:id`) | Closed: `ScreenHeader` scope + plan status badge, `SummaryStrip` plan totals, ruled installment rows, `LoadingRegion`/`Skeleton`, explicit button variants. |
| `receivable-detail.tsx` | Closed: `SummaryStrip` receivable totals, ruled section, `LoadingRegion`/`Skeleton`, explicit button variants. |
| `client-statement.tsx` (`/clientes`, `/:id/extrato`, `/:id/receber`, `/transacoes/deposito-cofre`) | Closed: `ScreenHeader` scope + primary action, `SummaryStrip` balances including oldest unpaid sale date, `FilterBar` period controls, full movement `Table` at `>= medium` (grouped rows on compact), `Pagination`, `formMeasure` width cap, `LoadingRegion`/`Skeleton`, explicit button variants. |
| `operation-feedback.tsx`, `use-retained-candidate.tsx`, `session-binding.tsx`, `claim-picker.tsx`, `money-expression.tsx` | Closed: explicit `secondary`/`text` variants on all shared recovery/helper buttons and skeleton loading in `session-binding.tsx`. |

**Known limits:** no command creates a close for session-less cashbox rows, so a missing-close blocker opens that day's rows for correction. Type classification is set in Categorias e tipos (Milestone 10), which the Dashboard and the period reports link to.

**Next action:** Milestone 9.

**Goal:** Daily ledger, Fiado balance, Fiado aging, Open-cheque aging, Cash-variance summary, and **Monthly reconciliation + lock** (`POST /setting/lock-month`).

**Scope boundary / key behaviors:** report defaults from the catalog, server-side aggregation only, drill-downs that return to the source report, structured lock blockers that deep-link into their resolution flows. **Gated:** Fiado balance and Fiado aging (gap H, server M7.7 Phase 5).

**Precondition:** Web M7 and the Design M4 report blueprints.

**Also in this milestone:** the M11 Dashboard, Upcoming settlements and Monthly financial report (Design 4.8.4). **Flow-alignment plan.** _Batch C (server M9.7; Design 4.9.11–4.9.12):_ statement reconciliation (OFX import, proposed matches, confirm displayed matches only), P&L by financial class and posting date with frozen locked months, shortage tracking, and the per-session/settlement-event revisions of the existing reports. _Batch D (server M9.8; Design 4.9.13):_ the employee statement and special-draws catalog.

---

## Milestone 9 — Time & Self-Service

**Execution status (2026-12-14): Complete for the local environment (all 7 phases and T01–T14 passed).** Own context in Meu turno, manager-selected and team contexts in Gestão. API owns calculations, effective-dated targets, lock enforcement and permissions.

### Phases and completion criteria

- [x] **Phase 1 — Frame & routing.** Replace the availability notice on `/turno/ponto`, `/turno/minhas-transacoes`, `/turno/banco-de-horas`, `/gestao/ponto` and `/gestao/ponto/banco-de-horas` with real screens under `src/components/time/`. Guard role and operator link before protected reads; preserve period, filters, page, row and focus through reload, Back and nested returns.
- [x] **Phase 2 — Ponto (Member only).** Branch-local today, one-tap Entrada/Saída (`PUT /timeentry` Member Action shape), segments and server totals. Explicit overnight choice when yesterday has an open segment (close yesterday vs start today). Repeated clicks dispatch one command; live running duration updates once per minute without screen-reader announcements; Managers/Admins never see the Member tap.
- [x] **Phase 3 — Gestão de ponto.** Filters (Operador, De/Até default current month, Situação, Somente em andamento, Em andamento primeiro on by default, Somente minhas), server paging, side-by-side detail on wide screens and full-screen detail below `breakpoint.wide`. Set day status, add segments, granular edit and remove segment, confirmed day removal with catalog text. Existing segments keep their ids with read-only Entrada in the day form; omission is never deletion; locked days are read-only with the lock reason.
- [x] **Phase 4 — Minhas transações.** Own totals and per-category breakdown with automatic share beside each figure, reusing `src/components/reports/operator-summary.tsx`. Link **Ver transações** sends `Mine` or `OperatorId`, never both.
- [x] **Phase 5 — Banco de horas.** Own view, team roll-up and single-operator view with `Sem registro` derived for missing days and per-day target (`TotalHours − BalanceHours`) only in the single-operator view. Kept separate from the M8 lifetime hour bank and linked where the blueprint specifies.
- [x] **Phase 6 — Recovery & authority fences.** Typed input survives failed saves and token renewal; writes without idempotency key or version recover a lost response by re-reading and never resending; role or branch changes close open dialogs and ignore late responses.
- [x] **Phase 7 — Verification (T01–T14).** Real browser and real API suite (`web/e2e/time*.spec.ts`) in a dedicated `time` Playwright project after `reports` (excluded from `regressions`), reading the API back after every write (14/14 passed):
  - **T01** All M9 routes by menu and direct link for Member, Manager and Admin; linked and unlinked.
  - **T02** Clock in, running duration, clock out, second segment; double click sends one command.
  - **T03** Yesterday still open: close yesterday; and, separately, start today.
  - **T04** Branch day changes while the page is open.
  - **T05** Manager filters, paging and in-progress first beyond one page.
  - **T06** Day status, new segment, edit and remove segment, remove day; existing segment ids kept.
  - **T07** Overlap, over 24 hours and invalid times refused verbatim, typed input kept.
  - **T08** Locked day: read-only, and a write refused when the lock lands after the page opened.
  - **T09** Own transactions with automatic share; **Ver transações** opens the right filter (`Mine` or `OperatorId`, never both).
  - **T10** Manager opens an operator from the Dashboard and returns to the same row and period.
  - **T11** Own, team and operator hours: inactive and empty operators, `Sem registro` days, targets across a settings change.
  - **T12** Monthly financial report → operator hours → day → back, preserving period, filters and focus.
  - **T13** Lost response, failed reread, token renewal while editing, role change and branch switch.
  - **T14** Keyboard navigation, focus return, 375 px, 200% text, both themes and axe on every M9 screen.

**Goal:** Clock in / out (Member), Time-entry management (Manager/Admin, including their own hours), My transaction summary, and My time-entry balance — own context in Meu turno, manager-selected context from Gestão.

**Scope boundary / key behaviors:** forgotten-punch triage through the `IsInProgress` filter, My transaction summary's automatic share (gated on gap H, server M7.7 Phase 5), the _Sem registro_ day labelling derived on the client from the window minus entries, and no Clock in / out tap for Manager/Admin.

**Precondition:** Web M4 and the Design M4 time blueprints. Independent of M5–M8, so it can be scheduled earlier if useful.

**Flow-alignment plan — Batch D (server M9.8 Phase 2; Design 4.9.14):** hour bank — carry-over balance and manager _Pagamento/Ajuste de horas_ entries with a reason, kept apart from attendance.

---

## Milestone 10 — Admin & Configuration

**Execution status: Complete (2026-12-14).** Screens live in `web/src/components/admin`. The admin commands carry no `Idempotency-Key`, and only `PUT /setting` carries `If-Match`: each one is sent once, a lost response is read back, and nothing is resent automatically.

### Phases

1. **Frame and shared pieces** — dispatch, Management-only guard before any read, list, editor and confirmation patterns, single-dispatch command with read-back.
2. **People and accounts** — Operadores, Contas dos operadores, Contas.
3. **Clientes** — list, editor, deactivation, statement access, creation from Nova transação.
4. **Classification and counting** — Categorias e tipos, reclassification, Produtos.
5. **Calendar and rules** — Feriados with import, Configurações.
6. **Access** — Membros da filial, read-only Convites.
7. **Proof** — unit tests, A01–A16, screenshots, final gates.

### Completion criteria

- [x] **10.1 Frame.** Every M10 route renders a real screen with its scope in the PageHeader and one primary action. A Member is refused before any protected read; Clientes is open to every role. Loading, empty, error, saving, success and stale states exist on each list; below `breakpoint.medium` tables become grouped rows.
- [x] **10.2 Operadores.** Login, **Sem login** and **você**; create, rename, link, unlink, deactivate; links to accounts and to the operator's records with exact return.
- [x] **10.3 Contas dos operadores.** Picker, assign, remove, set primary; the fiado account is explained as a separate grant; empty state for an operator without accounts.
- [x] **10.4 Contas.** Caixa with a new, existing or no fiado account and its Terminal CAIXA reference; bank account; cofre; pair, unpair, edit, deactivate. The type is immutable, busy coordination can be retried, and the OFX binding is reached on Conferência do extrato.
- [x] **10.5 Clientes.** Full-list search with the count announced; create and edit with masks and CPF digits; deactivation for Manager/Admin; statement access rule; a client created from Nova transação returns selected to that form.
- [x] **10.6 Categorias e tipos.** Both sections, immutable direction and category, every classification field, system types read-only with the reason, explicit **Sem classificação** and **Nenhuma**, and reclassification of the reviewed rows of an open period. The Dashboard links here.
- [x] **10.7 Produtos.** Counting order with move up and down, partial and unknown reorder results, protected **Diferença Caixa**; nothing promised about retired products (gap AA).
- [x] **10.8 Feriados.** Year selector, add, edit description, deactivate; import with source, preview, confirmation, counts, per-item status and provider outage.
- [x] **10.9 Configurações.** Read-only lock date linked to the month; workday durations; no request when nothing changed; confirmation with the effect date; stale version reloaded and reviewed.
- [x] **10.10 Membros da filial.** Role matrix, own-row and last-Admin protection with the reason; read-only Convites. Invite, resend, guided add/offboard and link requests stay with M11 and are never replaced by a direct removal.
- [x] **10.11 Across areas.** Typed input survives a failed save and a renewal; a lost response is read back and never resent; a role or branch change closes open dialogs and ignores late answers; go-live agrees with these screens.

### Acceptance — `web/e2e/admin*.spec.ts`, project `admin`, real browser and real API

Every case reads the API back after a write.

- [x] **A01** All routes by menu and direct link as Admin and Manager; Member refused before reads.
- [x] **A02** Operator create, rename, link, unlink, deactivate; link conflict verbatim.
- [x] **A03** Assign, primary, remove; the Member then sees exactly those accounts.
- [x] **A04** Caixa with new, existing and no fiado account; pairing conflict and unpair.
- [x] **A05** Bank account and cofre; edit; deactivation releases the pairing.
- [x] **A06** Client create as Member, duplicate CPF, search, edit; deactivation only as Manager.
- [x] **A07** A client created from Nova transação returns to the same form with its values kept.
- [x] **A08** Category and type create, edit, deactivate; system types cannot be changed.
- [x] **A09** Classification kept, changed and cleared; a past report behaves as the server defines.
- [x] **A10** Product create and reorder, partial failure, protected product; the next count follows the new order.
- [x] **A11** Holiday manual, import preview, import, repeated import and provider outage.
- [x] **A12** Settings unchanged, target change, lunch change and stale version.
- [x] **A13** Member role change by Manager and by Admin; own row and last Admin protected.
- [x] **A14** Lost response and failed reread on a create and on an edit: no second write.
- [x] **A15** Renewal during editing, role change with an open dialog, branch switch with a late reply.
- [x] **A16** A new branch configured only through these screens, then a real operator day: start, sale, count and approval. Keyboard, focus return, 375 px, 200% text, both themes and axe on every admin screen.

**Open items.** The server offers no recovery of a retired product (gap AA) and no cancellation of a pending invitation (gap AC). Durations are stored in hundredths of an hour, so only minutes divisible by 3 are accepted: the seeded 7h 20min (7.33) cannot be typed again once changed. `personalShortageThreshold` has no field in the Settings blueprint. Admin updates other than Configurações carry no version, so the last write wins. Invitations, guided add/offboard and link requests open their Milestone 11 notices. Spoken screen-reader and physical-touch checks were not done.

**Checks.** `test:reports-proof` runs the whole suite, A01–A16 included, on a stack built from this source; commands in [local administration](local-admin.md).

**Merged main (2026-12-16).** `test:reports-proof` passed once on a fresh stack: 161 tests across regressions, W01–W18, B01–B20, T01–T14 and A01–A16, none skipped. Two open tabs kept each other busy without end (the storage probe woke the other tab's shell, which probed again); the shell now reacts only to draft and operation keys. The branch-switch shell test waits for the other tab's own return to Login before reloading it.

**Goal:** Operators, Account assignment, Accounts, Clients (also counter work), Categories & Transaction Types, Products, Holidays, Settings, and Branch members.

**Scope boundary / key behaviors:** Clients keeps the entry mode and stays available to any branch role except deactivate. **Gated:** Account assignment's Tab pairing (gap L) and Accounts' deactivation rule (gap S), both server M7.7 Phase 5; Branch members' own-row guard (gap U) and member addition by invitation (gap C), both server M8. Products' deactivation warning/recovery only (gap AA, server DailyClose/Product; scheduling pending M7.7 close-out triage) is also gated; ordinary Product CRUD and reads proceed.

**Precondition:** Web M4 and the Design M4 admin blueprints. Until this lands, local and staging data come from the backend seeds and the server M8 command-line onboarding.

**Flow-alignment plan.** _Batch B (server M9.6; Design 4.9.8):_ cashbox with its paired fiado account by default and its Terminal reference, cofre account type, seeded expense types and repayment methods, Tarifa Especial role, system-owned close-form types, owner setup checklist items. _Batch D (server M9.6 Phase 3, M9.8, M10; Design 4.9.13, 4.9.15):_ pay items and effective-dated commission rules; the go-live screens — **Opening count** (server M9.6 Phase 3), **opening fiado balances and opening receivables** (M10 Part A) and **Access import** (M10 Part B: guide, mapping, dry run, confirmation). Batch B journeys use seeded openings.

---

## Milestone 11 — Account & Onboarding

**Execution status: Done (2026-12-18).** Account screens live in `web/src/components/account`, Plataforma in `web/src/components/platform`, the guided team flows, link requests and the setup checklist in `web/src/components/team`. Credential-bearing commands (Google sign-in, invitation registration, password change) are BFF routes under `/bff/session`; everything else goes through the forwarder.

**Checks (2026-12-19, final source, after review fixes):** typecheck, lint, format:check, unit tests (46 files, 466 tests), `LOTO_API_BASE_URL=<stack API> pnpm --filter @loto/web build`, and `test:reports-proof` on a fresh stack: 192 passed (regressions, operations, reports, time, admin, account U01–U31), B01–B20 and W01–W18 evidence verified. U24 screenshots at 375/900/1440, 200% text, light and dark are kept outside Git.

**Open:** live Google not verified (test-only provider); Google absent without `LOTO_GOOGLE_CLIENT_ID` is proven by a unit test only, since e2e builds always use the test provider; onboarding list is device-local (gap AB); pending invitations cannot be cancelled (gap AC); server refusals carry no machine-readable code, so the request-conflict and Google link-proof steps match the server's text. After a lost accept or Criar conta nothing the server returns says which branch the invitation is for (gap, server M8: the preview and `GET /branch/my-branches` share only the name, which is not unique, and a used link answers as an invalid one), so the result stays unconfirmed even when it worked; a branch id on the preview, or on the answer for a link this account already used, would settle it. Each identity command carries a random id (`x-loto-command`) and the tab names those that got no answer (`x-loto-unanswered`, kept in the tab's session storage): when the browser's last committed command is one of them, the BFF ends the unreceived scope and lets the browser's cookies decide at once. A tab that reports no loss (another tab, or a browser without that record) is still refused for 30 s (409 `session-scope-changed`, shown as a generic connection message). The last-Admin protection on Desligar is unit-tested only: in the UI the person's own-row protection always applies first. After a lost **Novo operador**, a new operator of the same name is taken as the one just created; a colleague creating that same name in the same seconds cannot be told apart, since the server does not say who created an operator. `DELETE /timeentry/segment/{segmentId}` sends `ETag` but the OpenAPI document omits it (server owner). On the Fila, **Resolver** opens the resolution in place: an in-app link to `Operadores?vinculo=` did not complete (reproduced, cause not isolated).

### Phases

1. **Session and capability plumbing** — BFF routes for the Google challenge and sign-in, invitation registration and password change, sharing login's identity start; password change and reset end every tab's authority; capability tokens read once from the fragment, stripped from the address and history, held in memory only.
2. **Account** — Minha conta, Alterar senha, Recuperar acesso (Login and Profile), Definir nova senha.
3. **Invitation and Google** — preview, register, sign in and accept, accept while signed in, switch account, decline; Continuar com Google on Login and Invitation with the link-proof step.
4. **Plataforma** — Nova lotérica wizard with a frozen request id, lookup by code, device list (gap AB), owner reissue.
5. **Team** — Adicionar funcionário, Desligar funcionário, operator-link requests (Hoje, Fila, Operadores), Convidar and Reenviar on Membros da filial, the setup checklist on the Fila de trabalho.
6. **Proof** — unit tests, U01–U31, screenshots, final gates.

### Completion criteria

- [x] **11.1 Minha conta.** Name change shown in the shell with or without a branch; e-mail, sign-in method and platform marker read-only; **Alterar senha** only with a password, otherwise **Receber link para criar senha**.
- [x] **11.2 Recuperar acesso.** From Login (editable e-mail) and Profile (read-only); one generic confirmation whatever the account; 429 and `Retry-After` verbatim; only an explicit **Enviar novamente**; an unconfirmed send never claims delivery.
- [x] **11.3 Definir nova senha.** Token from the link; the consequence of ending every session; missing, unusable and rate-limited links; an unknown result offers to sign in and never resets twice on its own.
- [x] **11.4 Capability links.** Read once from the fragment, removed from the address and history before any request, kept in memory only; a wrong route, a repeated, malformed or oversized token is refused; never in logs, storage, query keys or BFF responses; every redirect allow-listed; no referrer.
- [x] **11.5 Convite.** Preview; create a password account; sign in and accept; accept while signed in; another account → **Sair e usar outra conta**; decline with confirmation; invalid, expired, used and already-member. Success and **Abrir** come only from the command's own answer. After a lost answer memberships are read, never the command repeated: without a branch of that name the access is missing; with one the result is unconfirmed and the picker (`/filiais?escolher=1`) lists the branches without opening a single one by itself.
- [x] **11.6 Continuar com Google.** Login and Invitation, through the Google Identity Services adapter configured by `LOTO_GOOGLE_CLIENT_ID` and absent without it; challenge, sign-in and 409 `GOOGLE_LINK_PROOF_REQUIRED` with the same challenge, shown alone while it lasts. On the invitation, a lost answer is settled by signing in with Google without the invitation; the invitation is offered again only after the server refuses that sign-in. The browser test uses a test-only provider; live Google is not verified.
- [x] **11.7 Plataforma.** Nova lotérica wizard and lookup by code for platform operators; everyone else keeps the refusal. The device list is all there is (gap AB).
- [x] **11.8 Adicionar funcionário.** Operator, accounts, login invitation, summary; each completed step comes from the server, a failed step is retried alone, **Concluir depois** and re-entry rebuild from reads; a Manager never invites an Admin. After a lost answer only a record that did not exist just before the send counts as this one. An active member is linked (**Vincular a {membro}**) instead of invited; the summary names a missing terminal even with other accounts assigned.
- [x] **11.9 Desligar funcionário.** From an operator or a member; own access and the last Admin protected; optional account removal and deactivation; pending invitations listed without a cancel action (gap AC); the summary never claims more than was done.
- [x] **11.10 Solicitações de vínculo.** The Member asks from Hoje; Manager and Admin resolve from the Fila and Operadores; resolving rebuilds the Member's context without resending anything.
- [x] **11.11 Configuração inicial.** Required items, **Conforme o uso**, then the team, each **Concluído**, **Pendente** or **Não foi possível verificar**, with links into the existing screens and back; a failed read never reads as ready.
- [x] **11.12 Membros da filial.** **Convidar** and **Reenviar** by the role matrix; every M10 notice for M11 replaced by the real flow.
- [x] **11.13 Across areas.** Role, branch and session changes close open dialogs and ignore late answers; Sair and a password change end every open tab's authority; typed input survives renewal, passwords never stored; Mailpit is the only mail service.

### Acceptance — `web/e2e/account*.spec.ts`, project `account`, real browser, real API and Mailpit

- [x] **U01** Minha conta: name change with and without a branch, shown in the shell; Alterar senha absent for an account without a password.
- [x] **U02** Alterar senha: wrong current password verbatim, then success; this tab and a second tab lose authority; the new password signs in.
- [x] **U03** Recuperar acesso from Login for an existing and a missing e-mail: the same confirmation; one message reaches Mailpit; explicit resend.
- [x] **U04** Recuperar acesso from Minha conta (e-mail read-only) for an account without a password, then Definir nova senha creates it.
- [x] **U05** Definir nova senha: the token leaves the address and history; success ends other sessions; the used link is refused verbatim; a reload has no token.
- [x] **U06** Capability links: missing, malformed, repeated and oversized tokens; a query-string token; 429 with `Retry-After` on a spent capability budget.
- [x] **U07** Lost response on reset: unknown result, sign in with the new password, no second reset.
- [x] **U08** Convite: preview, create account and register, then the branch opens only when asked.
- [x] **U09** Convite with an existing account: sign in and accept; already a member refused verbatim.
- [x] **U10** Convite opened in a tab signed in as another account: mismatch, **Sair e usar outra conta**, accept with the invited account.
- [x] **U11** Convite: decline with confirmation; expired and replaced links unusable.
- [x] **U12** Lost response on accept and on register: memberships read back, the result shown as unconfirmed, nothing sent twice.
- [x] **U13** Continuar com Google on Login: unknown account refused, link-proof step with a wrong then right password on the same challenge.
- [x] **U14** Continuar com Google on Convite: new account, e-mail mismatch; Google absent when not configured.
- [x] **U15** Plataforma: platform operator creates a lotérica through the wizard; lost response resent with the same request id; lookup by code; non-operator refused.
- [x] **U16** Plataforma: owner reissue and acceptance shown; request conflict kept.
- [x] **U17** Adicionar funcionário: new operator, accounts, Member invitation with operator, summary; the invitation arrives in Mailpit and links the operator on acceptance.
- [x] **U18** Adicionar funcionário: failed and lost steps retried alone; Concluir depois and re-entry from Operadores; Manager cannot choose Administrador.
- [x] **U19** Desligar funcionário from an operator and from a member; own row and last Admin protected; pending invitation listed; summary from reads.
- [x] **U20** Solicitação de vínculo: Member asks from Hoje; Manager resolves from the Fila (create) and Operadores (link); the Member's Hoje rebuilds.
- [x] **U21** Configuração inicial on a new lotérica: pending items, links and return, completion collapses; a failed read shows **Não foi possível verificar**.
- [x] **U22** Membros: Convidar and Reenviar by role; Manager never sees Administrador; delivery status shown.
- [x] **U23** Across areas: two tabs and Sair in one; role change closes an open dialog; renewal keeps typed input; Google button absent without configuration.
- [x] **U24** Keyboard, focus, 375 px, 200% text without cut words, both themes and axe on every M11 screen.
- [x] **U25** Two branches with the same name, accept: a request that never reached the server and an accept whose answer was lost both stay unconfirmed and open nothing; an answered accept opens the invited branch.
- [x] **U26** The same two losses on Criar conta.
- [x] **U28** After a lost Criar conta the same tab signs in at once, also after a reload and a mistyped password; another tab stays fenced, and the lost answer's cookies arriving late open nothing.
- [x] **U27** Configuração inicial with 50 and 51 operators: 50 checked complete it, a failed check is unverified, 51 stay pending as **50 de 51 operadores verificados**.
- [x] **U29** Novo operador with an existing name: a create that never reached the server stays on step 1; with only its answer lost, the journey continues with the new operator.
- [x] **U30** Invitation with an older pending one for the same e-mail: a lost send is not reported as sent, from Adicionar funcionário or Membros; a lost answer finds the new invitation with its operator; a member is linked instead.
- [x] **U31** Continuar com Google on Convite: answer lost, request lost, and the link proof with **Cancelar**; the invitation is never resent on its own.

**Goal:** The auth & account screen set that design 0.4.6 catalogs: Invite accept (Criar senha or Continuar com Google), registration via invite, Forgot / Reset password, Profile, Change password, the session menu with server-side Logout, Continuar com Google on Login, the internal **Plataforma** area with the Nova lotérica wizard, the owner setup checklist on Manager Work Queue, the guided Add / Offboard employee flows, and the operator-link requests (gap V) across Cockpit, Work Queue, and Operators.

**Precondition:** Server M8 shipped and design 0.4.6 cataloged; Design M4 blueprints for the set. Closes the C/N/U/V qualified features left open in Web M4, M5, M7, and M10.

---

## Milestone 12 — Release Readiness

**Goal:** Ship the web app: hosting target and deployment pipeline aligned with server M9, CI running the standing gates plus the Playwright suite, an accessibility audit and performance budgets across the spine screens, error tracking, and security headers for the cookie session.

**Precondition:** Server M9 (staging/production environments) and the MVP feature milestones that release scope requires — including every flow-alignment batch (B, C, D) and its demonstration. The hosting decision is shared with `infra/` and recorded there.

### Phases & Criteria

| Phase | Scope | Status | Acceptance criterion |
| --- | --- | --- | --- |
| 12.1 | Security headers in `web/next.config.ts` | Done (local) | `Content-Security-Policy`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, `Permissions-Policy`, and HTTPS-only `Strict-Transport-Security` (via `x-forwarded-proto: https`); verified on production build over both HTTPS (`https://localhost:18443`) and direct HTTP (no HSTS), and across the full `test:reports-proof` browser suite. |
| 12.2 | Performance & accessibility budgets (Lighthouse) | Done (local, verified non-redirect) | Desktop Lighthouse 13.8.0 measured all 6 production screens with real authenticated sessions (including an opened `/fechamentos/{sessionId}` close-day screen and `/transacoes/nova`), asserting real `h1` headings and non-`/entrar` final URLs; all 6 screens passed every budget (Perf 99–100, A11y 100, LCP <= 907 ms, TBT 0 ms, CLS <= 0.013) with full JSON reports saved outside Git. |
| 12.3 | Hosting & CI alignment | Done (local) | Non-root `infra/Dockerfile.web` (`user=node`) integrated in `infra/docker-compose.prod.yml` behind Caddy; `.github/workflows/ci.yml` and `.github/workflows/web-e2e.yml` pass `actionlint` and run standing gates + on-demand browser suite; `WEB_SENTRY_DSN` is optional. Rebuild after changing the public DSN to update the browser and CSP. |

### Performance & Accessibility Budgets (Lighthouse 13.8.0, production build, desktop)

**Recorded budgets:** Performance >= 95, Accessibility = 100, LCP <= 1,500 ms, TBT <= 100 ms, CLS <= 0.05.

| Screen | Route | Verified `<h1>` | Perf | A11y | BP | LCP (ms) | TBT (ms) | CLS | Budget status |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Login | `/entrar` | `Entrar` | 100 | 100 | 96 | 214 | 0 | 0.000 | Pass |
| Hoje | `/f/{branchId}/turno/hoje` | `Hoje` | 99 | 100 | 96 | 888 | 0 | 0.003 | Pass |
| Close day | `/f/{branchId}/fechamentos/{sessionId}` | `Fechar dia` | 99 | 100 | 96 | 886 | 0 | 0.013 | Pass |
| New transaction | `/f/{branchId}/transacoes/nova` | `Nova transação` | 100 | 100 | 96 | 220 | 0 | 0.012 | Pass |
| Queue | `/f/{branchId}/gestao/fila` | `Fila de trabalho` | 99 | 100 | 96 | 907 | 0 | 0.011 | Pass |
| Dashboard | `/f/{branchId}/relatorios/dashboard` | `Dashboard` | 100 | 100 | 96 | 751 | 0 | 0.013 | Pass |

No budget violations were found; no `web/src` edits were needed.

### Local Checks & Open Items

- **Security headers proof (production build):**
  - Over HTTPS behind Caddy (`https://localhost:18443/entrar`): `Content-Security-Policy`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
  - Over direct HTTP (`http://127.0.0.1:3000/entrar`): all security headers present **without** `Strict-Transport-Security`.
- **Earlier browser baseline with headers enabled:** `pnpm --filter @loto/web test:reports-proof` passed **161/161** (0 failed, 0 skipped, 0 flaky; `B01–B20 and W01–W18: all required evidence verified`).
- Gallery SSR renders all 54 enum groups. CI includes the Chrome gallery suite. All 31 Chrome gallery tests passed locally.
- Browser and server error hooks passed two local receiver tests. Chrome also verified redaction for uncaught errors and rejected promises against a loopback receiver. Chrome confirmed release and environment tags and one event per category during a burst. No external receiver configured.
- Typecheck, lint, formatting, 30 tooling tests, 475 unit tests and production builds with tracking enabled and disabled passed locally.
- Public HTTPS responses passed per-request script nonce and protocol checks. Chrome owner sign-in passed behind Caddy. Keep DNS unproxied.
- Caddy supplies the visitor address to both session and API forwarding. Production Compose passed seven login checks for distinct clients, forged headers and the shared account budget.
- **Open external items (owner):** Provision Hostinger VPS, Registro.br domain, Cloudflare DNS, Sentry project, and execute hosted GitHub Actions runs after push.

## Milestone 13 — Contract follow-ups

Spec v70 (2026-12-20), server Milestone 12. Browser project `contracts` (`e2e/contracts.spec.ts`, K01–K16) runs after `account` and in the whole suite.

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 13.1 | Close day / Fix & resubmit: deactivated rows marked **Desativado**, correctable until approval, never cleared by a blank field; legacy-only whole-count protection | Done | `count-model.ts`, `session-close.tsx`, `money-expression.tsx`; K01, K02, K03 |
| 13.2 | Products: the deactivation dialog names the unapproved closes that count the product and waits for that reading | Done | `products.tsx`, `admin-kit.tsx`; K04 |
| 13.3 | **Cancelar convite** on Membros da filial and Desligar funcionário; lost answer settled by `GET /invitation/{id}` | Done | `invite-dialog.tsx`, `members.tsx`, `offboard.tsx`; K05, K06, K07 |
| 13.4 | Lost accept/register/Google settled by the preview's `BranchId`; **Abrir** only for that branch | Done | `invitation.tsx`; U12, U25, U26, U31 updated where the id settles the answer; K08, K09 |
| 13.5 | Decisions read `ErrorCode`, never text (Google proof, onboarding conflict, e-mail mismatch, unusable reset link; guarded-write conflicts carry the code); session BFF passes the code through | Done | `classify.ts`, `guarded-write.ts`, `session-client.ts`, `server/session/service.ts`, `server/bff/session-responses.ts`, `google-entry.tsx`, `platform.tsx`, `reset-password.tsx`; K10 |
| 13.6 | Plataforma lists onboardings from the server with paging and keeps Consultar por código; device-only list removed and cleared | Done | `platform.tsx`, `platform-store.ts`; K11 |
| 13.7 | **Registrar turno esquecido** and **Reposicionar turno** (Manager/Admin), from the Fila and the shift's close | Done | `past-shift.tsx`, `branch-offset.ts`, `destinations.ts`; K12, K13, K14 |
| 13.8 | A Member's tap beside a manager's edit keeps both writes | Done | K15 |
| 13.9 | Keyboard, 375 px, 200% text, both themes, axe on new/changed screens | Done | K16 |
| 13.12 | Review round 3: both past-shift forms check the interval's order on resolved instants, never on `hh:mm` text; a record-form end in a repeated hour also takes its first occurrence after the start | Done | `past-shift.tsx` (`orderProblem`); unit: kept 23:40 (01:40Z) → typed 23:20 = 02:20Z, reversed 22:50 stays 00:50Z; K13 (16/02/2019: 23:40 → 23:20 saved as 01:40Z–02:20Z; 22:50 refused on Fim with no request) |
| 13.11 | Review round 2: a rearrange keeps the exact stored instant of an endpoint left as shown (seconds, repeated-hour occurrence); an edited end in a repeated hour follows the start; the cancel confirmation sends `issueRevision` | Done | `branch-offset.ts` (`wallToUtcCandidates`, `keptOrTypedInstant`; unit: repeated 23:10 kept as 02:10Z, seconds kept, edited end → 02:50Z), `past-shift.tsx`, `invite-dialog.tsx`; K13 (both reviewer cases, persisted UTC asserted), K07 (stale confirmation → server message, new link still previews), K16 (dialog width checked after each size/text/theme with long e-mails; keyboard open, Escape and Manter convite restore focus) |
| 13.10 | Review round 1: zone-based past-shift conversion; rearrange bound to its form's version; honest recovery after a lost rearrange; field-level errors, focus to the summary on each submit, rem-sized grids (one column at 200% text), full-width compact actions; reissue verified by `GET /invitation/{id}`; a long e-mail wraps in the offboarding list and in every dialog description instead of widening or being clipped (found by the extended sweep and screenshot review) | Done | `offboard.tsx`, `ui/dialog.tsx`, `branch-offset.ts` (unit: present-day, Jan 2018 −02:00, 2018-11-04 gap, 2018-02-17 repeated hour, midnight), `past-shift.tsx`, `invite-dialog.tsx`; K06 (cancel held at the BFF until the accept is in flight), K12 (historical gap date refused on the field, nothing sent), K13 (background refresh keeps the form's `If-Match`), K14 (recovery message, no false successor claim), K16 (200% at 375/900/1440, rearrange by keyboard, returned close, offboarding cancel, layout assertions) |

### Choices

- Branch wall time ↔ UTC for the past-shift commands uses the IANA zone `GET /branch/current` publishes (`timeZone`, v70) with that zone's rules on the chosen date (`Intl`; historical daylight saving included); a skipped wall time is refused on its field; no zone → nothing is sent.
- The rearrange form keeps the version it was filled from; a lost rearrange answer read back confirms the interval only and says the chain effects are unverified (links to the Fila of both dates).
- The custodian list offers active operators (`GET /operator`); the API also accepts inactive ones.
- A cancelled invitation reads `Expired` with `CancelledAt`; the screen labels it **Cancelado**.

### Real checks

- 2026-12-24: shared, web and mobile typecheck, lint and format:check pass; unit tests `@loto/api` 109, `@loto/core` 325, web 472, mobile 96 (mobile after `generate:auth` regenerated `src/data/auth-policy.generated.ts` from the new OpenAPI document); `LOTO_API_BASE_URL=http://127.0.0.1:59999 pnpm --filter @loto/web build` passes.
- Browser, fresh stack built from the final source (2026-12-24), focused runs with `--no-deps`: regressions 46/46, operations 42/42, time 14/14, admin 18/18, account 31/31, contracts 16/16 (K01–K16); none skipped or flaky. Screenshots of every new or changed screen (375/900/1440 px, 200% text, both themes) reviewed against the blueprints; they stay outside Git.
- Review round 1 (2026-12-24/25): web typecheck, lint, format:check, unit 473, build pass; `@loto/api` 109, `@loto/core` 325, mobile Jest 1575 (45 suites), `export:check` and `generate:check` pass. Fresh stack rebuilt from the final source: contracts 16/16, regressions 46/46, operations 42/42, time 14/14, admin 18/18, account 31/31; none skipped or flaky. The first run of the extended K13/K16 failed on two test defects (a non-bubbling `visibilitychange`; typeahead before the options loaded), then found a real overflow in Desligar step 2 at 375 px/200%; screenshot review found the dialog description clipping a long e-mail; both fixed and the whole set rerun.
- Review round 3 (2026-12-25): web unit 476 (branch-offset 7), typecheck, lint, format:check, build pass; design docs valid. Fresh stack from the final source: contracts 16/16 (K13 with the 16/02/2019 crossing and reversed cases), regressions 46/46, operations 42/42, time 14/14, admin 18/18, account 31/31 on the first run; none skipped or flaky. Server, shared and mobile code unchanged this round.
- Review round 2 (2026-12-25): web typecheck, lint, format:check, unit 475, build pass; `@loto/api` 109 (header-site pin 216 → 218 for the cancel body), mobile typecheck, lint and Jest 1575 after `generate:auth`; `export:check`/`generate:check` pass. Fresh stack from the final source: contracts 16/16, regressions 46/46, operations 42/42, time 14/14, admin 18/18, account 31/31 on the first run; none skipped or flaky.
- Existing tests updated to v70 behaviour: W05 (deactivated row stays correctable; manifest step renamed), `writes.spec` (stale result carries `code`), A13 (Cancelar convite copy), U12/U25/U26/U31 (lost answers settled by branch id); A01 waits for Hoje's reads before recording.

### Mobile changes (next lane)

1. Close day / Fix & resubmit: read `isProductActive`/`isEditable` on review items; mark deactivated rows, keep them editable while `isEditable`, never send a deactivated row blank; drop the whole-count block when the server sends `isProductActive`.
2. Opening proposal / start: show deactivated proposal items (`isProductActive = false`) for acknowledgment and include them in the acknowledged items.
3. Products: before deactivating, read `GET /product/{id}/usage` and name the unapproved closes.
4. Invitations: **Cancelar convite** (`POST /invitation/{id}/cancel` with `{ issueRevision }` of the invitation shown) on members and offboarding; settle a lost answer with `GET /invitation/{id}`; show **Cancelado** when `cancelledAt` is set; hide Reenviar for cancelled invitations.
5. Invitation journey: after a lost accept/register/Google answer, match memberships by `preview.branchId` (`src/account/*`).
6. Replace message-text decisions with `ApiError.errorCode`: `mobile/src/account/forms.tsx` (`apiMessage`), `mobile/src/account/google.tsx` (`GOOGLE_LINK_PROOF_REQUIRED`), `mobile/src/account/password.tsx` (`SECURITY_TOKEN_INVALID`); review the bare-409 decisions in `mobile/src/ledger/detail.tsx`, `mobile/src/admin/common.tsx` and `mobile/src/data/failures.ts` against the codes.
7. Platform list is Web-only today; if mobile shows Plataforma, use `GET /platform/onboarding`.
8. Time entry: no change needed; a tap without `If-Match` is no longer refused as stale (`TIMEENTRY_COORDINATION_BUSY` is retryable).
9. Update the native label oracle only if a future enum value is added (none in v70).

### Open items

- None for v70: the independent review accepted the work and the design reconciliation on 2026-12-25; both design markers are v70.
- Codex lane gap: none required; `web/src/server/session/backend.ts` already returns the `ApiError`, whose new `errorCode` the session service reads.

## Milestone 14 — Account deletion and privacy

- [x] Privacy P01–P08 passed with PostgreSQL, Mailpit and the signed Google fixture. Both proof modes, two tabs, scoped multi-branch Admin resolution, uncertain-operation block, receipt-only recovery with local cleanup, Members, Operators, queue and statement UI, and same-address re-entry.
- [x] P09–P11 passed. Public links, configured and absent associations, keyboard, axe and visual comparison of nine views at 375, 900 and 1440 px, both themes and 100%/200% text.
- [x] P03 and P06 also scan refusal and unknown-result states with axe at all three widths, both themes and both text sizes. Account storage tests cover migration, conflicts, platform submission and late saves.
- [x] CI supplies the four public contact settings to its bundle and smoke fixture. Compose forwards them to Docker build arguments and the web service. Local CI bundle and image builds passed. Both public pages served all four fixture values. The bundle and container startup refused missing contacts, and the image build refused a missing support address. Actionlint and ShellCheck passed.
- [x] Configured production build, missing-setting rejection, configuration tests and Caddy validation passed. Caddy runtime returned both association files as JSON over HTTPS and excluded a synthetic query token from the upstream-failure log. Web tooling 34/34, unit 492/492, gallery 31/31, typecheck, lint and format passed.
- [x] Account deletion and privacy independently accepted against v72. Privacy P01–P11 passed.
- [ ] Owner and lawyer approval of public wording and retention, production signing and real-device association checks.
