# Past shifts — blueprint

> **v70 (2026-12-20), Web M13; independently accepted 2026-12-25.** Semantics: [Record a past shift](../../docs/screens.md#record-a-past-shift) and [Rearrange a past shift](../../docs/screens.md#rearrange-a-past-shift); rules in spec §6.20 *F2*. Mobile has no plan for these screens: recording and moving past shifts stay a manager's desk task.

Sometimes a shift happens and nobody opens it in Lotero: the power was out, the operator forgot, the manager covered the drawer by hand. These two screens let a Manager or Admin put that shift back into the cashbox's chain afterwards, or move one already declared, without inventing custody that never existed. Both lean on the shipped commands and on the close the shift already has: the screens set the interval and the custodian, and the counts are then entered on that shift's own close like any other.

## Record a past shift

### Regions, in reading order

1. **PageHeader** — title **Registrar turno esquecido**; context line **Turno passado de um caixa · {data de bloqueio dd/MM/yyyy | Nunca bloqueado}**. No primary action in the header: the form owns it.
2. **Explanation** — one paragraph, body type, measure-limited: the shift is recorded already finished and in draft; its opening comes from the previous shift of this cashbox; the counts are entered on its close afterwards; later shifts of this cashbox may have their opening changed.
3. **Result** *(after a confirmed answer)* — success [Notice](../components/notice.md) **Turno registrado no servidor.** with caixa · data · turno {Sequence} · situação; the count of moved movements when any; the later shifts whose opening changed (`AffectedSessions`, each a link to its close with **abertura a reconferir** or **diferença de abertura revista**), or **Nenhum turno seguinte teve a abertura alterada.**; actions **Contar o turno** (primary, the declared shift's close) and **Voltar para a fila** (the Fila on that date).
4. **Error summary** *(local validation)* — [ErrorSummary](../components/notice.md) **Confira os campos do turno.** listing each problem as a link to its field; the same message sits on the field, which is marked invalid. Each submit with problems moves focus to the summary.
5. **Section "Turno"** — a field grid of columns at least 20rem wide inside a 48rem measure (two columns at 100% text from `breakpoint.medium`, one below and at 200% text at every width): **Caixa** (NativeSelect of Terminal accounts), **Data do turno** ([DateField](../components/date-picker.md), max = branch today), **Início** and **Fim** ([TimeField](../components/date-picker.md), *Horário da filial, 24 horas*), **Responsável pelo caixa** (operators of the branch), **Motivo** ([Textarea](../components/input.md), max 500, *Fica no histórico do turno.*). Under the fields, **Turnos deste caixa em {data}**: the other shifts of that cashbox and day with their wall-clock interval, custodian, status badge and **Abrir fechamento**, so an overlap is visible before sending. Then the command feedback and **Registrar turno** (primary).

### Behaviour

- **Interval.** The person types branch wall times; the screen converts them to the UTC instants the contract takes under the rules of the IANA zone `GET /branch/current` publishes (`TimeZone`, v70) **on the chosen date** — historical daylight saving included, never today's offset or the device's zone. A wall time the zone skipped that day (the start of daylight saving) shows *Este horário não existe nesta data na filial (mudança de horário de verão).* on its field and nothing is sent. A repeated wall time (the hour after daylight saving ends) resolves to its first occurrence for **Início**, and for **Fim** to its first occurrence after the start — so 23:40 → 23:20 across that hour is a valid 40-minute interval (spec §6.9 clock). Without a usable zone the screen shows **Não foi possível ler o fuso horário da filial.** and sends nothing. The interval must end after it starts — checked on the resolved instants, never by comparing `hh:mm` text, and refused on **Fim** — inside one branch day and in the past; the server is the gate (`SESSION_DECLARE_WINDOW_INVALID`, `SESSION_DECLARE_OVERLAP`, verbatim).
- **Custodian.** Any operator of the branch the list offers; the custodian gains no authority from it. A refusal (`SESSION_CUSTODIAN_NOT_FOUND`) renders verbatim.
- **Counts and the next opening.** Nothing is counted here. The new shift is not an opening source until its count is saved on its close; from then on the next shift of the cashbox inherits it (§6.12), and a later acknowledged shift receives a discrepancy revision instead.
- **Month lock.** A date at or before the lock date shows *{data de bloqueio}: esta data está em mês bloqueado.* on the date field and disables **Registrar turno**; the server refuses it too (`DAILYCLOSE_LOCK_DATE_VIOLATION`).
- **Lost answer.** `POST /session/declare` carries an Idempotency-Key frozen with the request on the device. A lost answer shows **Resultado não confirmado** with **Verificar e tentar novamente**, which resends the identical request and key: the server replays its first result, so the shift is recorded once. The form stays locked until the result is confirmed.

## Rearrange a past shift

### Regions, in reading order

1. **PageHeader** — title **Reposicionar turno**; context line **{caixa} · {data atual dd/MM/yyyy} · {data de bloqueio}**; the close status badge.
2. **DetailList** — **Responsável pelo caixa**, **Horário atual** (wall-clock interval), **Situação do turno** (custody state label), **Turno no caixa** (Sequence).
3. **Eligibility notice** *(when the shift cannot move)* — info Notice **Este turno não pode ser reposicionado agora.**: only a finished shift in draft whose start the operator did not acknowledge moves; recall or reopen a sent or approved one first.
4. **Result / recovery notices** — the same success Notice as recording; **Resultado não confirmado** with **Ler o turno atual**; after that read, **O turno foi reposicionado, mas os efeitos não foram confirmados.** with **Abrir fechamento** and **Fila de {data antiga}** / **Fila de {data nova}**; **O turno mudou desde que o formulário foi preenchido.** with **Usar o horário atual**; **O turno mudou, mas não para o horário enviado.** with **Usar o horário atual**; a stale refusal **O turno mudou desde a sua leitura.** with **Ler o turno atual**; any other refusal verbatim.
5. **Section "Novo horário"** — **Nova data**, **Início**, **Fim** (columns at least 15rem wide inside a 48rem measure: three at 100% text from `breakpoint.medium`, one below and at 200% text), **Motivo**, the other shifts of the target day, a helper paragraph (the shift's movements move with it; counts are corrected on its close; later shifts at the old and the new position may have their opening changed), then **Reposicionar turno** (primary) and **Abrir fechamento**.

### Behaviour

- **Kept instants.** An endpoint whose day and time the person leaves as shown is sent back as the stored instant, unchanged — its seconds and, in a repeated wall hour, its occurrence are kept. Only an edited endpoint is converted from the wall time; an edited **Fim** in a repeated hour takes the first occurrence after the start, and an end whose instant still falls at or before the start's is refused on **Fim** with nothing sent.
- **Version.** The form is a snapshot of one read and keeps that read's version; the command sends `If-Match` with it. A background re-read (refetch on focus) that brings a newer version updates **Horário atual** but never re-targets the form: the screen shows **O turno mudou desde que o formulário foi preenchido.**, and a send still carries the form's version, which the server refuses. A stale version (`SESSION_STALE_WRITE`) is never resent with a newer version: **Ler o turno atual** rereads the shift and the lock date and refills the form from the server.
- **Lost answer.** Nothing is resent on its own. **Ler o turno atual** reads the shift: a new version with exactly the interval sent confirms the move, but a read carries no chain result, so the screen does **not** claim which later shifts changed opening or how many movements moved — it says those effects are unverified and links the Fila of the old and the new date, where returned shifts show; the old version means nothing changed and the person may send again deliberately; anything else is reported as changed.
- **Month lock.** A target date, or the current one, at or before the lock date disables the command with the field message; the server refuses locked old and new dates and locked successors (`DAILYCLOSE_LOCK_DATE_VIOLATION`, `SESSION_LOCKED_SUCCESSOR`).
- **Refusals.** Active custody, an acknowledged start, a reconciled movement or unresolved history are refused by the server and shown verbatim (`SESSION_REARRANGE_NOT_ALLOWED`, `SESSION_REARRANGE_RECONCILED_ROW`, `SESSION_UNRESOLVED_HISTORY`).

## Entry points and access

- The **Fila** header offers **Registrar turno esquecido** for its selected day (`?data=`); the close of an eligible shift offers **Reposicionar turno** beside its people. Both routes are management destinations (`/gestao/turnos/registrar`, `/gestao/turnos/{id}/reposicionar`); a Member gets the access-unavailable page, and the API refuses any other role.

## Layout, focus and accessibility

| Width | Arrangement |
|---|---|
| ≥ `breakpoint.medium` | two-column (record) or three-column (move) field grid; day list under the fields |
| < `breakpoint.medium` | one column; actions stack full width; the day list stacks interval, custodian and status |
| 200% text, any width | one field column (the columns are sized in rem); nothing scrolls sideways |

Every field has a visible label; the time fields announce *Formato hh:mm, 24 horas*. Errors reach the ErrorSummary and the field. The result Notice is announced politely and its primary link is the next focus target. Both themes use semantic tokens only; at 200% text the grid becomes one column and nothing scrolls sideways.
