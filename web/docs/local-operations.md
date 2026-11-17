# Local operations development

M5–M7 run as one local cycle. Local proof and independent acceptance are separate: a reviewer handoff requires all W01–W18 groups, production checks and a fresh owner scenario. The executable proof records the actual exit code, report hash, source/contract hashes and Next build ID; it refuses skipped, failed, flaky, incomplete or stale evidence. Canonical v68/design v67 reconciliation and spoken/physical-device acceptance remain separate.

## Route and contract inventory

Every route is within the authenticated `/f/{branchId}` scope. Mode and filters grant no authority. Source paths below are relative to `web/src/components/operations/`.

| Route or region                                                             | Source                                                        | Authoritative contracts                                                                                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `/turno/hoje`, `/fechamentos/abrir`                                         | `operator-day.tsx`                                            | complete priority reads, own/other Draft counts, workstation, opening proposal and explicit acknowledgment             |
| `/fechamentos/{id}`, `/correcao`                                            | `session-close.tsx`, `count-model.ts`, `session-ledger.tsx`   | guarded autosave, blind count, exact submitted attempt, day ledger/generated sources, Conferir/Recontar, submit/recall |
| Session custody                                                             | `session-custody.tsx`                                         | complete history, finish/offer/accept/dispute/withdraw, management exception                                           |
| `/transacoes`, `/nova`, `/{id}`                                             | `transaction-ledger.tsx`                                      | paging/filters, preview, current custody, historical session/reason, guarded edit/finalize/cancel                      |
| `/clientes`, `/{id}/extrato`, `/{id}/receber`, `/transacoes/deposito-cofre` | `client-statement.tsx`                                        | paginated server statement, signed credit, explicit repayment method, protected cofre pair                             |
| `/transacoes/cheque-pre-datado/novo`, `/{id}`                               | `cheque-plan.tsx`                                             | accepted server schedule, Draft plan, exact atomic finalization, guarded row edits                                     |
| Receivable region                                                           | `receivable-detail.tsx`                                       | whole-cheque custody/deposit, return, re-presentation, fiado conversion and history                                    |
| `/gestao/liquidacoes`                                                       | `banking-workspace.tsx`, `claim-picker.tsx`                   | provider identity/terms, versioned partial claims, whole-cheque batch, observed movement/recolhimento                  |
| `/liquidacoes/comprovantes/{id}`                                            | `bank-receipt.tsx`                                            | exact receipt, unknown fee distinct from zero, versioned fee-evidence history                                          |
| `/gestao/fila`, `/gestao/conferencia/{id}`                                  | `manager-queue.tsx`, `session-close.tsx`, `session-batch.tsx` | queue, independent auxiliary reads, exact batch, approve/reject/reopen                                                 |
| Opening responsibility                                                      | `opening-responsibility.tsx`                                  | complete sequenced history, current attribution, locked-source append adjustment                                       |
| Return context                                                              | `operational-navigation.tsx`                                  | owning-API validation, retained filters/page/scroll/focus/mode                                                         |

The API owns finance, FIFO, source versions, custody and permissions. Ordinary entries omit `SessionId`; the server binds active custody. Historical physical entries require a manager's explicit existing session and reason. Generated contracts and the BFF allowlist are unchanged. Members use scoped self-context accounts; management guards mount before management hooks.

`operation-feedback.tsx` retains the original idempotent request/key/version through uncertain outcomes. Confirmed receipts survive failed reads. Non-idempotent actions never replay automatically. Entry forms require an explicit new-operation action after confirmation. Retained form candidates contain input, not authority or versions; count drafts preserve unsupported product rows and block whole-count writes.

Queue refreshes retain mounted forms while decisions wait for valid reads. Confirmations remain outside resolved rows, including atomic batch approvals and responsibility attribution. The date picker retains partial pt-BR typing until blur; API date filters remain calendar strings.

Command recovery checks run one at a time and retain uncertainty when renewal pauses writes during a read. Financial controls also disable dispatch while writes are paused. Regression coverage is in `test/unit/operational-command.test.tsx`.

There is no global receipt/claim discovery endpoint. Supported workflows select a verified transaction ID or open the exact receipt returned by a command. Full OFX matching, reports, M11 setup and deployment are outside this delivery claim.

## Run and verify

From the repository root:

```sh
pnpm --filter @loto/web e2e:stack start
```

The launcher prints the actual entry URL and private `state.json`. Its synthetic credentials, owned resources and current build identity stay in the guarded temporary directory. Separate operator/manager/verification identities are created through supported onboarding APIs. Assertions never sign in as the active UI identity.

The default fixture executable is `server/tests/WebE2EHost`: it compiles the API's existing configuration and mounts the real controllers/services. It replaces only `IBranchClock`, using a private file and startup guards for Development, loopback URLs and the disposable test database. It exposes no clock/seed/auth-bypass endpoint. Temporal cases advance that server clock through ordinary writes and restore `real` after each case. Tokens use their ordinary real expiry. `LOTO_WEB_E2E_TEMPORAL=0` starts the ordinary API for a non-temporal demo; the complete proof requires the temporal fixture host.

```sh
pnpm --filter @loto/web typecheck
pnpm --filter @loto/web lint
pnpm --filter @loto/web format:check
pnpm --filter @loto/web test
LOTO_WEB_E2E_STATE="<private-state.json>" pnpm --filter @loto/web test:operational-proof
LOTO_API_BASE_URL="<actual-owned-api-url>" pnpm --filter @loto/web build
```

`test:operational-proof` runs the actual root `pnpm --filter @loto/web test:e2e` command, including its regression dependency, with one worker. It enables private browser traces for successful and failed cases. `proof-*/runner.log`, `playwright.json`, `playwright.json.run.json` and `summary.json` live under the owned stack directory. The summary names every W ID, executed assertion, persisted API step, actual command/exit, captures and source/build/contract identity. A green exit is mandatory; screenshots or handwritten status flags cannot substitute for assertions. The original `test:e2e` command remains available for focused diagnostics.

To validate an existing full proof again:

```sh
LOTO_WEB_E2E_STATE="<private-state.json>" \
  node web/tooling/operational-evidence.mjs \
  "<proof-directory>/playwright.json" "<proof-directory>/summary.json"
```

The validator also requires the companion real runner record and existing trace files. Reusing a stack after source changes is refused; rebuild before collecting final evidence. Ordinary production builds exclude E2E and styleguide probes. Production verification drives the operator session→movement→count→independent review against that build, rather than a fixture-only page.

If server/shared boundaries change, also run `@loto/api export:check`, `generate:check`, shared tests/typechecks and the affected server regression suites. No generated files are edited by hand. The current compatible server correction is confined to installment first-due-date validation and receipt recovery across branch midnight; it changes no DTO/OpenAPI shape.

## Scenario map

`e2e/operational-manifest.json` is the required assertion map. `e2e/operations.spec.ts` drives the primary cycle; `e2e/operations-completion.spec.ts` covers additional FIFO, stale batch, locked-period, authority/renewal, paging and keyboard cases.

| IDs     | Named scenarios                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W01–W04 | Roles/privacy, workstation and zero/nonzero opening, complete day, separate cashboxes and matching/different/disputed custody                                                        |
| W05–W07 | Blind arithmetic/count retention, AA/stale concurrency, transaction/plan Draft resolution, lost response and authority/renewal                                                       |
| W08–W10 | Fiado FIFO/credit and cofre legs; cheque lifecycle/late posting/midnight receipt; provider partial settlements, fee evidence, stale-all and bank facts                               |
| W11–W12 | Fixed queue groups/backlog, 101 sessions, signed precise mean, typed pt-BR day, stable date across branch midnight, personal alerts; duties, sole-manager reason and atomic batches  |
| W13–W16 | Rejection/correction/reopen; current and locked responsibility chains/superseded source; validated resolver origins; decision receipt/reason retention through renewal and role loss |
| W17–W18 | Keyboard-only login/opening/movement/count/review, themes/375px/enlarged text/axe; shell/session/writes/go-live regressions and CSV-import-to-operator flow                          |

## Owner demo and lifecycle

The private owner handoff supplies actual URLs, fresh scenario names and credential paths for the running final-source environment. Use separate browser profiles for simultaneous operator/manager sessions. Keep those credentials and raw captures outside Git. The fixture includes free local Mailpit delivery only; no customer activation or external messages are involved.

```sh
pnpm --filter @loto/web e2e:stack stop "<private-state.json>"
pnpm --filter @loto/web e2e:stack start
```

Stop only the state returned by this checkout's owned launcher. The command removes its recorded processes/containers, including an ordinary production Web process if recorded there. Restart builds current source and returns fresh resources, URLs and credentials. Temporary state is not guaranteed to survive reboot or cleanup. Other checkouts, mobile resources and user devices are not reset.

`docs/check-loto-doc-sync.sh` separately reports the inherited canonical v68/design v67 review mismatch. No marker is bumped mechanically; a green operational proof is not semantic or independent acceptance.
