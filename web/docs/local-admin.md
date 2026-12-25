# Local administration development

Web M10 runs on the same owned local stack as [local operations](local-operations.md) and [local reports](local-reports.md).

## Route and contract inventory

Every route is inside the authenticated `/f/{branchId}` scope. **Clientes** is open to every role; the others need Manager or Admin. Paths are relative to `web/src/components/admin/`.

| Route                           | Source                                   | Contracts                                                                         |
| ------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------- |
| `/gestao/operadores`            | `operators.tsx`                          | operator CRUD, optional login, pending link requests counted                      |
| `/gestao/contas-dos-operadores` | `assignments.tsx`                        | grants per operator, one primary; the conta fiado is a separate grant             |
| `/gestao/contas`                | `accounts.tsx`                           | caixa, conta bancária, cofre; pairing; Terminal CAIXA; immutable type             |
| `/clientes`                     | `clients.tsx`                            | full-list search; CPF sent as digits; the same editor opens inside Nova transação |
| `/gestao/categorias`            | `categories.tsx`, `reclassification.tsx` | categories, types, classification, reviewed reclassification of an open period    |
| `/gestao/produtos`              | `products.tsx`                           | counting order; deactivation names the unapproved closes that count the product   |
| `/gestao/feriados`              | `holidays.tsx`                           | yearly list, batch entry, preview and import                                      |
| `/gestao/configuracoes`         | `settings.tsx`                           | workday durations with `If-Match`; the lock date is read-only                     |
| `/gestao/membros`               | `members.tsx`                            | role matrix; invitations: Reenviar, Cancelar convite (lost answer → reread)       |

`contracts.ts` holds the pure rules and `admin-kit.tsx` the shared list, editor, confirmation and command pieces. Apart from `PUT /setting`, these commands carry neither `Idempotency-Key` nor `If-Match`: each is sent once, and a lost response is settled by **Verificar o resultado**, which only reads.

## Run and verify

The stack and proof commands are those of [local reports](local-reports.md#run-and-verify). The `admin` Playwright project (`e2e/admin*.spec.ts`, A01–A16) runs after `reports`. One area alone, from the repository root:

```sh
LOTO_WEB_E2E_STATE=<state> pnpm --filter @loto/web exec playwright test admin.spec.ts --no-deps
```

Holiday imports read `e2e/holiday-provider.mjs` on loopback. Nager.Date answers three fixed dates and BrasilAPI is always unavailable; the public services are never called.

`LOTO_WEB_E2E_SCREENSHOTS=<private directory>` makes A16 save every screen at 375, 900 and 1440 px and at 200% text, in both themes.

## Contract follow-ups (Web M13)

The `contracts` project (`e2e/contracts.spec.ts`, K01–K16) runs after `account`. One run, from the repository root:

```sh
LOTO_WEB_E2E_STATE=<state> pnpm --filter @loto/web exec playwright test contracts.spec.ts --no-deps
```

It covers deactivated products in a close, Cancelar convite, the invited branch's id, error codes, the Plataforma list, **Registrar turno esquecido** and **Reposicionar turno** (`/gestao/turnos/registrar`, `/gestao/turnos/{id}/reposicionar`, source `components/operations/past-shift.tsx`) and a clock tap beside a manager's edit. `LOTO_WEB_E2E_SCREENSHOTS=<private directory>` makes K16 save every new or changed screen at 375, 900 and 1440 px and at 200% text, in both themes.
