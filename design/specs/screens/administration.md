# Administration and configuration — blueprint

> **Design M4 · D04 (2026-10-20), review pending.** Feeds **Web/Mobile M10** (Branch members' invitation list and the link-request resolution ship with **M11**). Semantics: catalog entries [Operators](../../docs/screens.md#operators-admin), [Account assignment](../../docs/screens.md#account-assignment-admin), [Accounts](../../docs/screens.md#accounts-admin), [Clients](../../docs/screens.md#clients-admin--counter), [Categories & Transaction Types](../../docs/screens.md#categories--transaction-types-admin), [Products](../../docs/screens.md#products-admin), [Holidays](../../docs/screens.md#holidays-admin), [Settings](../../docs/screens.md#settings-admin), [Branch members](../../docs/screens.md#branch-members-admin). Contracts: server M2/M6 CRUD, M7.7 Phases 4, 5.3, 6, 7 and M8 Phases 2, 4, 5 — shipped. **Remainders:** Products' deactivation warning/recovery for retained close values (gap AA) and withdrawing a pending invitation (gap AC).

Configuration screens share one quiet pattern: a header with the main create action, a labelled list, and a restrained editor — a [dialog](../components/modal-sheet.md) for short records, an inline section for longer ones. Server guards are the authority; the UI disables what it knows will be refused and still renders the server's message when a race gets there first.

## Shared admin frame

PageHeader (title + primary **Adicionar …** action) · optional search over a complete collection (Clients only) · [Table](../components/table.md) (wide) / grouped list (compact) with the record's explicit action · editor dialog with FormFields and **Salvar** / **Cancelar** · destructive actions (**Desativar …**) as danger outline with a confirmation stating the consequence. States everywhere: loading, empty (with the permitted create action), error (verbatim, input kept), saving, success (the list re-reads; a Toast only when the editor closed). Returns: Gestão navigation; paired journeys return to their source admin screen.

> **Design 4.9.8 revision (2026-11-02), canonical v61; source semantics reconciled.** Accounts, grants and seeded classifications follow the financial foundation. App implementation remains separate work.

## Operators (admin)

- **List:** Nome (+ **você** badge on the caller's own operator) · Login (member name and e-mail, or **Sem login**) · actions **Editar**, **Contas** (Account assignment for this operator), **Transações** (manager-selected summary), **Desligar** (Offboard employee). Primary action **Adicionar funcionário** (Add employee); a secondary **Novo operador sem login** opens the plain create dialog.
- **Solicitações de vínculo** section (above the list when any are pending): each request with person, **solicitado em {data/hora}** and **Resolver**. Resolving opens a dialog: link to an existing operator without login (Select) or **Criar operador para {pessoa}**; on success the dialog reports **Vínculo criado** and, when `HasUsableAccount` is false, continues with **Atribuir terminal** (Account assignment). Each step's result shows separately; a link without resolution is reported as such.
- **Editor:** Nome · Login (Select of active members not linked elsewhere; **Remover login** clears the link and keeps the operator). Link conflicts render verbatim.

## Account assignment (admin)

- **Header:** operator picker (Select) — the screen is always about one operator.
- **List:** Conta · Tipo (copy §5 label) · Instituição / Número · **Principal** marker · actions **Definir como principal**, **Remover**. **Adicionar conta** opens a Select of unassigned accounts with the Terminal/Tab distinction explained: **A conta fiado é uma autorização separada; ela não vem junto com o terminal.**
- **Empty:** **Este operador ainda não tem contas. Sem um terminal atribuído, ele não consegue registrar transações.** with **Adicionar conta**.

## Accounts (admin)

- **List:** Nome · Tipo · Instituição / Número · Pareamento (**Pareado com {conta}** / **Sem conta fiado**) · actions **Editar**, **Criar conta fiado** (Terminal without a Tab), **Parear** / **Desfazer pareamento**, **Desativar**.
- **Create:** choose **Caixa**, **Conta bancária** or **Cofre**. Caixa starts with **Criar conta fiado nova** selected (`CreateTabAccount=true`); existing pairing sends `ExistingTabAccountId`; explicit **Sem conta fiado** sends `CreateTabAccount=false`. Select its physical Terminal CAIXA (`TerminalId`) or let the server create the reference. Pairing grants no permission: assign caixa and fiado separately. Cofre uses `POST /account/safe` with name and optional institution/number, with no terminal, pairing, session or variance. Type is immutable; cofre editing uses account update. Cheque custody and cofre to bank remain M9.7.
- **Deactivate confirmation:** states that the pairing is released in the same action. Coordination busy is retryable.

## Clients (admin + counter)

- **List:** Nome · Telefone · CPF (masked) · actions **Ver extrato** (Client statement), **Editar**, **Desativar** (Manager/Admin only). Local search over the complete list (**Buscar por nome**), with the result count announced.
- **Editor dialog:** Nome, Telefone, CPF (normalized to digits on submit), CEP, Endereço, Telefone 2, E-mail, Observações. CPF conflicts verbatim. Opened inline from Transaction — Create, it returns the created client to that form.
- **Access:** client CRUD is available to any branch role in either mode, except deactivation. **Ver extrato** follows the Client statement gate: Manager/Admin, or a Member holding an active Tab grant; otherwise show the catalog's permission/setup explanation without fetching the statement.

## Categories & Transaction Types (admin)

- **Two sections** (Tabs on compact): **Categorias** — Nome · Direção padrão (label) · **Editar nome** · **Desativar**; **Tipos de transação** — Nome · Categoria · Regra de vencimento · Exige conta fiado e cliente · **Forma de recebimento de fiado** (label or —) · **Recebível** (`SettlementInstrument`) · **Relatório financeiro mensal** (`MonthlyFinancialRole`) · system marker (**Automática** badge for every system-owned type) · actions. Classification labels follow copy §5; use `dom.settlement-instrument.*` and `dom.monthly-financial-role.*` when rendered as badges.
- **Type editor:** Categoria (create only; immutable after), Nome, Regra de vencimento, Exige conta fiado e cliente, Forma de recebimento de fiado (offered only for an entrada type that requires a conta fiado and a client — the control explains the condition when unavailable), Recebível and Relatório financeiro mensal. The classifications are independent of names and settlement timing; the financial role requires an In category for Tarifa de bolão and Tarifa especial and an Out category for Sobra. Preserve the read values on update; explicit **Sem classificação** (Recebível) / **Nenhuma** (Relatório financeiro mensal) clears the corresponding marker. Explain before saving that reclassification changes reports of existing rows, including locked months, without changing movements, official variance or locks. Retired types keep their classifications and cannot be edited; system types stay read-only with their returned classifications: BolaoFee carries BolaoServiceFee and SpecialFee carries SpecialDrawServiceFee. Explain the generating close field, fiado command or protected cofre transfer; manual create/update/deactivate is unavailable. Fresh branches seed Dinheiro (CountedCash) and PIX (NonCash) without a default, Tarifa Especial under Receita, and the 32 added expense types under Despesas Administrativas (15), Pessoal (11) and Financeiras (6), alongside the existing Despesas Comerciais types. Existing branches require the reviewed explicit seed map; never adopt unrelated same-name custom types or infer markers from names.
- **Empty:** permitted create action.

## Products (admin)

- **List** in counting order: Ordem · Nome · actions **Editar**, **Desativar**; reorder by editing `DisplayOrder` (move up/down buttons, not drag-only). The **Diferença Caixa** row shows a lock marker and **Produto do sistema** — rename/deactivate disabled with the reason.
- **Deactivation warning (v70, gap AA resolved):** the **Desativar {produto}?** dialog reads `GET /product/{id}/usage` first and lists, under **Fechamentos não aprovados que contam este produto**, each close as caixa · data · situação · valor, or says none does; **Desativar produto** stays disabled until that reading arrives, and a failed reading offers **Tentar ler de novo**. Those closes keep the count and can correct it until approved. There is no reactivation action.

## Holidays (admin)

- **Header:** year selector; actions **Importar feriados nacionais** and **Adicionar feriado**.
- **List:** Data · Descrição · **Editar descrição** · **Desativar** (the date is immutable — the editor says **Para mudar a data, desative e crie de novo.**).
- **Import flow:** a dialog: source (copy §5 labels), include optional federal holidays → **Ver prévia** (table: Data · Descrição · Tipo · **Já existe** marker · Fonte) → **Importar** → result counts (**{n} importados · {m} ignorados**) and per-item status. A single-source outage renders verbatim.
- **Empty year:** **Nenhum feriado em {ano}.** with **Importar feriados nacionais**.

## Settings (admin)

- **Regions:** **Data de bloqueio** (read-only DetailList row with **Ir para fechamento mensal**) · **Jornada** form: Meta diária, Desconto de almoço acima de 6h, acima de 4h — duration inputs showing `7h 20min` style values, with the inline helper about effect dates (catalog copy) · **Salvar** (disabled while unchanged).
- **Save:** only a real change opens the catalog's confirmation (target changed vs only lunch tiers); value-identical saves send nothing. Stale `ETag` → **Recarregar e conferir**.

## Branch members (admin)

- **Two sections:** **Membros** — Nome (+ **você**) · E-mail · Função (badge label) · Ativo · actions **Alterar função** (role matrix; disabled on the own row with **Você não pode alterar o próprio cargo**) and **Remover acesso** (→ Offboard employee); last active Admin's actions disabled with the reason. **Convites** — filter by Situação (default **Pendente**); rows: E-mail · Função · Operador · Situação badge (`dom.invitation-status.*`) · Válido até · Envio (`dom.mail-delivery-status.*`) · **Reenviar** (with an optional operator change for Member invitations).
- **Primary action:** **Convidar** (dialog: E-mail, Função limited by the role matrix, Operador for Member invitations) and **Adicionar funcionário** (guided).
- **Cancelar convite (v70, gap AC resolved):** a row action on a pending invitation the person may send (never on an Admin invitation for a Manager), beside **Reenviar**. Its confirmation reads **Cancelar convite?** · **O link enviado para {e-mail} deixa de valer agora. Para dar acesso depois, envie um novo convite.** with **Manter convite** / **Cancelar convite** (danger). Success toasts **Convite para {e-mail} cancelado.**; the row leaves the Pendente filter and shows **Cancelado** under the other filters. The confirmation sends the invitation's `IssueRevision` as shown: if it was reissued while the confirmation was open, the server refuses (`INVITATION_CHANGED`, message verbatim in the dialog) and the new link keeps working. A lost answer shows **Resultado não confirmado** and **Verificar o resultado**, which only reads the invitation; a lost **Reenviar** is verified the same way, by `GET /invitation/{id}`.

## Verification boundary

Static: lists, editors, guards and states. Real-UI (Web/Mobile M10/M11): role-matrix variants as Manager and Admin, own-row and last-Admin disabling with readable reasons, pairing races, import preview at 375px, and dialog focus return on every editor.

## Owner setup checklist — financial configuration

Compose existing account, grant and opening-proposal reads: show each caixa, Terminal CAIXA reference, paired fiado and intended operator grants. **Sem conta fiado** links to pairing; pairing never replaces a separate fiado grant. Missing cofre links to **Criar cofre**, followed by explicit destination grants. A cofre grant never starts caixa custody. Opening stays **não informada** until acknowledged or explicitly zero through session start. Missing seeds and unresolved legacy field rows render verbatim server errors with management links. No new onboarding command or inferred financial policy.

### v63 bank source configuration — semantic increment (Design 4.9.10–4.9.11)

For a BankAccount, keep **Instituição** and **Número** as existing display fields. A separate **Identidade do extrato OFX** group reads `GET /bank-statement/account-binding?BankAccountId` and creates through `POST /bank-statement/account-binding` with the explicit bank code (BANKID) and source account identifier (ACCTID). Show the server binding id/version and actor; BRL is the supported currency. One immutable binding belongs to one ledger bank account: the form explains that a different physical source requires a different ledger account identity, rather than rewriting imported evidence. No bank credentials or live connector. Creation is Manager/Admin, active bank only, Idempotency-Key; a conflict keeps the input and backend errors verbatim. Source tags: `[DTO] RequestBankStatementAccountBindingJson`, `ResponseBankStatementAccountBindingJson`; v63 semantics independently accepted 2026-11-05; actual app UI acceptance remains pending.


Provider business-day timing includes a zero-day rule: a weekend/holiday basis rolls to the next business day; calendar-day zero retains the basis. Fresh branches have dedicated recolhimento In/Out types with InternalTransfer and no drawer→cofre system role. Existing branches require explicit reviewed configuration of these types and PIX/MarketPlace instruments; no seed-name backfill rewrites old snapshots.

## Special draws

**v67, Design 4.9.13; semantics independently accepted 2026-11-08.** Manager/Admin enters through management administration or the statement's selected source. PageHeader states **Sorteios especiais** and current branch; the primary **Cadastrar sorteio** opens name, modality, inclusive period, contest and prize fields. Table/List keeps active/retired revision history, stable ids and direct source links. Expanded allocation rows show the exact official SpecialFee session/effect/revision/value, source date, posting date, amount, reason/evidence and actor. No display-name/product matching or automatic proportional distribution.

The statement-linked summary displays server **Tarifa Especial oficial**, **Distribuída**, **Sem distribuição** and **Origem sem mapeamento**, without summing on device. These are per selected employee/month; the current contract does not promise a whole-branch draw-sales dashboard. **Distribuir tarifa**, **Corrigir distribuição**, **Cancelar distribuição** and **Encerrar sorteio** are explicit typed commands; retained retired identity is still readable. An unsupported legacy source cannot be selected as if mapped. A stale source revision or fee over-allocation requires reread/review; it never silently reclassifies a locked fee. Source transaction and variance remain unchanged.

**Fee sources (v68).** The employee statement lists the fees a distribution can start from, so **Distribuir tarifa** opens from a visible row and never asks for an identifier. The row and its two views are specified in [Employee statement](reports-and-month-lock.md#employee-statement). The form repeats the session date, the present value and its revision, because a new distribution always targets the fee as it stands now. A correction starts from the registered allocation and works only while the fee is still at the revision it recorded; once the fee has changed, cancel that allocation and distribute the present fee.

Wide layout has catalog above source allocation table and one side panel; medium stacks the panel; 375px/enlarged text uses labelled cards with complete names/dates/values. Use PageHeader/Table/List/Disclosure/Notice/confirmation and established MoneyInput/DateField, `sem.surface.default`, `sem.text.primary`, `sem.text.secondary`, `sem.border.control`. Retirement/informational source evidence uses neutral wording, no false paid-success status. Keyboard order is heading → catalog → selected history → allocation actions; dialogs focus their heading/first field and return to the selected draw/source row. Preserve reason/evidence and selection on error; render backend ErrorMessages verbatim. Loading/empty/history/retired/unmapped/undistributed/stale/locked/error/uncertain write states remain distinct; uncertain writes preserve payload/key/precondition and never auto-retry. Exact source and validated origin determine return. Web M8 and Mobile M8 implement the screens and own their UI/native acceptance; the M10 import is specified in [Go-live](go-live.md#go-live).

M9.8 v67: rule configuration may shorten an unchanged locked-start rule only to surrender an open future tail, then create the next rate without overlap. Draw totals retain a single root identity across revisions; locked allocation checks cover all ancestors. Allocation corrections show source date and posting date, with their signed delta in the posting month.

M9.8 v67: allocation publication cannot precede publication of its exact referenced draw revision. Preserve the older business/source date separately; an earlier cutoff has neither the new catalog revision nor its allocation.
