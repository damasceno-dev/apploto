# Local reports development

Web M8 runs on the same owned local stack as [local operations](local-operations.md). A green local proof is not independent acceptance.

## Route and contract inventory

Every route is inside the authenticated `/f/{branchId}` scope and needs Manager or Admin. Paths are relative to `web/src/components/reports/`.

| Route                                                                                  | Source                                                      | Contracts                                                                                                                             |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `/relatorios/dashboard`                                                                | `overview.tsx`                                              | one management-overview snapshot; sections and source links; stale data kept and marked when a refresh fails                          |
| `/relatorios/movimento`, `/saldo-fiado`, `/fiado-por-idade`, `/cheques`, `/diferencas` | `ledger-reports.tsx`                                        | server totals and paging; posted/occurred cutoffs; drill-down to the transaction, statement, cheque or close                          |
| `/relatorios/a-receber`, `/financeiro-mensal/{ano}/{mes}`                              | `period-reports.tsx`                                        | real windows, branch date, completeness flags                                                                                         |
| `/relatorios/fechamento-mensal/{ano}/{mes}`                                            | `month-close.tsx`                                           | readiness and blockers with resolvers; explicit lock (`If-Match`, no replay); an unknown result is read back from the setting         |
| `/relatorios/resultado-por-classe`, `/diferencas-por-pessoa`                           | `financial-result.tsx`                                      | frozen class at posting, unknown fee, pending classification, current attribution and late adjustment                                 |
| `/gestao/conferencia-extrato`                                                          | `statement-verification.tsx`                                | binding, OFX import (2 MB, no movement), proposals, explicit review, all-or-nothing confirm                                           |
| `/relatorios/funcionarios`, `/{id}`, `/{id}/banco-de-horas`                            | `employee-statement.tsx`, `hour-bank.tsx`, `people-kit.tsx` | append-only pay, commission, hour-bank and configuration revisions; explicit commission registration and reconcile; server print HTML |
| `/gestao/sorteios-especiais`                                                           | `special-draws.tsx`                                         | draw catalog and append-only allocations                                                                                              |
| `/gestao/operadores/{id}/transacoes`                                                   | `operator-summary.tsx`                                      | operator registrations by period and category; link to the ledger filtered by operator                                                |

The API owns totals, cutoffs, locks and permissions. The browser client parses responses keeping, per object and field, the server's text of any number with more than 15 significant digits; query results carry those texts through structural sharing, and report money displays read the text of the field they show, so large totals and means keep every digit and two fields that parse to the same number keep their own text (`src/lib/exact-decimals.ts`). The BFF accepts up to 3 MiB only for `POST /bank-statement/import`. Every other request keeps the 1 MiB limit.

The employee statement lists each official special fee (`specialDraws.fees`, with its allocated amount); the first allocation of a fee starts there. An earlier period or cutoff shows each fee as published then, and a new allocation targets its current revision and value. Known limit: no command creates a close for session-less cashbox rows, so a missing-close blocker opens that day's rows.

## Run and verify

From the repository root:

```sh
pnpm --filter @loto/web e2e:stack start
```

The command prints the entry URL and the private state path. Then:

```sh
LOTO_WEB_E2E_STATE=<state> pnpm --filter @loto/web test:reports-proof
```

This runs the whole browser suite once: the regressions, W01–W18 and B01–B20 (`e2e/reports.spec.ts`, `e2e/reports-review.spec.ts`). `e2e/reports-manifest.json` names every B test and each `assert:`/`api:` step it must pass. `tooling/reports-evidence.mjs` then verifies one passing execution per listed test, every listed step, a Playwright trace byte-identical to the one the proof run hashed, whose entries all parse as trace events, with a recorded browser session, runner frames and steps from that test and navigation and traffic to this stack, and the exact runner log recorded by the proof run. It also requires complete W01–W18 evidence, the same source, contract and build identity before and after the run, and the hash of the server assemblies the stack launched the API from, unchanged since launch. Results stay in `reports-proof-*` under the stack's private directory. `node --test tooling/reports-evidence.test.mjs` covers the verifier's refusals.

Production build against the owned API:

```sh
LOTO_API_BASE_URL=<apiUrl from the state> pnpm --filter @loto/web build
```

Stop the stack:

```sh
pnpm --filter @loto/web e2e:stack stop <state>
```

## Owner demo

Sign in at the printed entry URL as a fake user from the private state file. The Manager reaches every report from **Relatórios**, plus **Conferência do extrato** and **Sorteios especiais** in **Gestão**. Use only synthetic OFX files.
