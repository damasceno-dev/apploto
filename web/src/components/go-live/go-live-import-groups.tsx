'use client';
import { useState } from 'react';
import { type RequestGoLiveResolutionJson, type ResponseGoLiveImportJson } from '@loto/api';
import { parseCalendarDate as asCalendarDate } from '@loto/core';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input, Textarea } from '@/components/ui/input';
import { DateField, TimeField } from '@/components/ui/date-picker';
import { Notice } from '@/components/ui/notice';
import { Picker } from './go-live-controls';

/** Readable names of the Access tables; the technical name stays visible beside them. */
export const sourceTableLabels: Record<string, string> = {
  TblLancamentos: 'Lançamentos',
  TblEstoque: 'Contagens do caixa',
  TblRegistroPonto: 'Ponto',
  TblMovimentacaoBancoHoras: 'Banco de horas',
  TblRelMensal: 'Itens mensais',
  TblLoteriaEspecial: 'Loterias especiais',
  TblConfiguracao: 'Bloqueio do Access',
  TblContas: 'Contas',
  TblClientes: 'Clientes',
  TblTipoCategoria: 'Tipos',
  TblProduto: 'Produtos',
  TblUsuario: 'Usuários',
  TblItemRel: 'Itens de remuneração',
};

export const actionLabels: Record<string, string> = {
  Map: 'Associar cadastro existente',
  CountedSession: 'Contagem de turno histórico',
  SessionField: 'Relatório ou taxa do turno',
  Transaction: 'Lançamento histórico',
  ImportedDebt: 'Dívida fiado histórica',
  PayItem: 'Item mensal de remuneração',
  HourOpening: 'Saldo inicial de horas',
  HourPayment: 'Pagamento de horas',
  HourAdjustment: 'Ajuste de horas',
  Attendance: 'Registro de ponto',
  AttendanceEvidence: 'Evidência do ponto, sem novo efeito',
  SpecialDraw: 'Loteria especial',
  LockBoundary: 'Confirmar bloqueio legado',
  OpeningFiado: 'Obrigação fiado inicial',
  OpeningCheque: 'Cheque inicial',
  Exclude: 'Excluir da ativação',
};

export const dispositionOptions = [
  { value: 'OutsideScope', label: 'Fora do recorte: fica só como evidência' },
  { value: 'KnownIrrelevant', label: 'Sem efeito operacional, evidência preservada' },
  { value: 'UnresolvedHistory', label: 'Histórico desconhecido — bloqueia a ativação' },
];

const groupActions: Record<string, readonly string[]> = {
  TblLancamentos: ['Transaction', 'ImportedDebt', 'OpeningFiado', 'OpeningCheque', 'Exclude'],
  TblEstoque: ['CountedSession', 'SessionField', 'Exclude'],
  TblRegistroPonto: ['Attendance', 'Exclude'],
  TblMovimentacaoBancoHoras: [
    'HourOpening',
    'HourPayment',
    'HourAdjustment',
    'AttendanceEvidence',
    'Exclude',
  ],
  TblRelMensal: ['PayItem', 'Exclude'],
  TblLoteriaEspecial: ['SpecialDraw', 'Exclude'],
};

export type SourceRow = { table: string; record: Record<string, string>; sourceId: string };

/** Calendar date (YYYY-MM-DD) of a source row, from the exporter's yyyy/MM/dd text. */
export const rowDate = (record: Record<string, string>) =>
  (record.lco_data ?? record.est_data ?? record.pon_data ?? record.mov_data ?? '')
    .slice(0, 10)
    .replaceAll('/', '-');

/** Drops empty fields so device storage and the saved mapping keep only real decisions. */
export function compact(resolution: RequestGoLiveResolutionJson): RequestGoLiveResolutionJson {
  return Object.fromEntries(
    Object.entries(resolution).filter(
      ([key, value]) =>
        value !== null &&
        value !== undefined &&
        value !== '' &&
        !(key === 'historyComplete' && value === false),
    ),
  ) as RequestGoLiveResolutionJson;
}

/**
 * The server requires each cashbox's imported counts to be numbered 1, 2, 3… in date order. Recomputes that sequence for
 * every counted day of each cashbox and gives the day's report/fee slots and cashbox movements the same number (none when
 * the day has no counted shift). Returns only the decisions whose sequence changes.
 */
export function numberShifts(
  rows: readonly SourceRow[],
  decisions: Record<string, RequestGoLiveResolutionJson>,
): Record<string, RequestGoLiveResolutionJson> {
  const decisionOf = (row: SourceRow) => decisions[`${row.table}:${row.sourceId}`];
  // The editor keeps a typed sequence as text; compare it as a number (blank is 0).
  const given = (decision: RequestGoLiveResolutionJson) =>
    decision.sequence === null || decision.sequence === undefined || decision.sequence === ''
      ? 0
      : Number(decision.sequence);
  // Per cashbox and date, the shifts a person distinguished (by the sequence they gave), in that order.
  const shifts = new Map<string, Map<string, number[]>>();
  for (const row of rows)
    if (row.table === 'TblEstoque' && decisionOf(row)?.action === 'CountedSession') {
      const account = row.record.con_id ?? '';
      const byDate = shifts.get(account) ?? new Map<string, number[]>();
      const date = rowDate(row.record);
      const shift = given(decisionOf(row)!);
      const list = byDate.get(date) ?? [];
      if (!list.includes(shift)) list.push(shift);
      byDate.set(date, list);
      shifts.set(account, byDate);
    }
  // Consecutive numbers across the cashbox: dates in order, and same-date shifts in their reviewed order.
  const renumber = new Map<string, Map<string, Map<number, number>>>();
  for (const [account, byDate] of shifts) {
    let next = 1;
    const perDate = new Map<string, Map<number, number>>();
    for (const date of [...byDate.keys()].sort()) {
      const map = new Map<number, number>();
      for (const shift of [...byDate.get(date)!].sort((a, b) => a - b)) map.set(shift, next++);
      perDate.set(date, map);
    }
    renumber.set(account, perDate);
  }
  const changed: Record<string, RequestGoLiveResolutionJson> = {};
  for (const row of rows) {
    const decision = decisionOf(row);
    if (!decision?.action || decision.action === 'Exclude') continue;
    const account =
      row.table === 'TblEstoque'
        ? row.record.con_id
        : row.table === 'TblLancamentos'
          ? row.record.id_conta
          : undefined;
    if (account === undefined || !renumber.has(account)) continue;
    if (row.table === 'TblEstoque' && !['CountedSession', 'SessionField'].includes(decision.action))
      continue;
    const map = renumber.get(account)!.get(rowDate(row.record));
    // A slot or movement follows the shift it named; with one shift that day it joins it; otherwise it has none.
    const next =
      map === undefined
        ? null
        : (map.get(given(decision)) ?? (map.size === 1 ? [...map.values()][0]! : null));
    const current = given(decision) === 0 ? null : given(decision);
    if (current !== next || typeof decision.sequence === 'string')
      changed[`${row.table}:${row.sourceId}`] = compact({ ...decision, sequence: next });
  }
  return changed;
}

interface Group {
  key: string;
  table: string;
  label: string;
  rows: SourceRow[];
}

function buildGroups(imported: ResponseGoLiveImportJson, rows: readonly SourceRow[]): Group[] {
  const name = (table: string, idColumn: string, nameColumn: string, id: string | undefined) =>
    imported.tables[table]?.find((x) => x[idColumn] === id)?.[nameColumn] || `nº ${id ?? '—'}`;
  const account = (id?: string) => {
    const row = imported.tables.TblContas?.find((x) => x.con_id === id);
    return row ? `${row.con_tipo} ${row.con_identificacao || row.con_id}` : `Conta nº ${id ?? '—'}`;
  };
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const r = row.record;
    let label: string | null = null;
    switch (row.table) {
      case 'TblLancamentos':
        label = `${account(r.id_conta)} · tipo ${r.id_tipo} ${name('TblTipoCategoria', 'tipo_id', 'tipo_nome', r.id_tipo)} · ${r.lco_sinal} · ${r.lco_data_pagamento ? 'com pagamento' : 'sem pagamento'}`;
        break;
      case 'TblEstoque':
        // One cashbox day is one shift: its counts, report and fees are decided together.
        label = `${account(r.con_id)} · contagem, relatório e taxas`;
        break;
      case 'TblRegistroPonto':
        label = `${account(r.con_id)} · ponto`;
        break;
      case 'TblMovimentacaoBancoHoras':
        label = `${account(r.con_id)} · ${r.mov_tipo}`;
        break;
      case 'TblRelMensal':
        label = `${account(r.rel_idconta)} · item ${name('TblItemRel', 'id_item', 'item_nome', r.Id_item)}`;
        break;
      case 'TblLoteriaEspecial':
        label = 'Loterias especiais';
        break;
    }
    if (label === null) continue;
    const key = `${row.table}|${label}`;
    const group = groups.get(key) ?? { key, table: row.table, label, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
}

interface Decision {
  action: string;
  accountId: string;
  disposition: string;
  reason: string;
  operatorId: string;
  historyComplete: boolean;
  start: string;
  end: string;
  from: string;
  to: string;
}

const emptyDecision: Decision = {
  action: '',
  accountId: '',
  disposition: 'OutsideScope',
  reason: '',
  operatorId: '',
  historyComplete: false,
  start: '',
  end: '',
  from: '',
  to: '',
};

/**
 * One decision settles every source row with the same account, type, sign and payment evidence
 * (lançamentos) or the same account and product (contagens). Applying it writes ordinary per-row
 * decisions into the draft; the server still validates and stores each row.
 */
export function GroupDecisions({
  imported,
  rows,
  decided,
  today,
  disabled,
  operatorOptions,
  accountOptions,
  onApply,
}: {
  imported: ResponseGoLiveImportJson;
  rows: readonly SourceRow[];
  decided: Record<string, RequestGoLiveResolutionJson>;
  today: string;
  disabled: boolean;
  operatorOptions: readonly { value: string; label: string }[];
  accountOptions: readonly { value: string; label: string }[];
  onApply: (next: Record<string, RequestGoLiveResolutionJson>) => void;
}) {
  const [search, setSearch] = useState('');
  const groups = buildGroups(imported, rows).filter(
    (group) =>
      !search ||
      `${sourceTableLabels[group.table] ?? group.table} · ${group.label}`
        .toLocaleLowerCase('pt-BR')
        .includes(search.toLocaleLowerCase('pt-BR')),
  );
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState('');
  const [decision, setDecision] = useState<Decision>(emptyDecision);
  const [confirmed, setConfirmed] = useState(false);
  const blocking = new Map<string, number>();
  for (const issue of imported.preview?.issues ?? [])
    blocking.set(
      `${issue.table}:${issue.sourceId}`,
      (blocking.get(`${issue.table}:${issue.sourceId}`) ?? 0) + 1,
    );
  const suggestions = new Map(
    imported.suggestions.map((item) => [`${item.table}:${item.sourceId}` as string, item] as const),
  );
  const pending = groups.reduce(
    (sum, group) =>
      sum + group.rows.filter((row) => !decided[`${row.table}:${row.sourceId}`]?.action).length,
    0,
  );
  const update = (patch: Partial<Decision>) => {
    setDecision({ ...decision, ...patch });
    setConfirmed(false);
  };
  const selected = groups.find((group) => group.key === open);
  const inRange = (row: SourceRow) => {
    const date = rowDate(row.record);
    return (!decision.from || date >= decision.from) && (!decision.to || date <= decision.to);
  };
  const target = selected ? selected.rows.filter(inRange) : [];
  const needsTimes = decision.action === 'CountedSession';
  const needsHistory = decision.action !== '' && decision.action !== 'Exclude';
  const ready =
    target.length > 0 &&
    decision.action !== '' &&
    decision.reason.trim().length > 0 &&
    (!needsTimes || (decision.start !== '' && decision.end !== '' && decision.operatorId !== '')) &&
    confirmed;
  const apply = () => {
    const next: Record<string, RequestGoLiveResolutionJson> = {};
    for (const row of target) {
      const key = `${row.table}:${row.sourceId}`;
      const base = decided[key];
      const suggestion = suggestions.get(key);
      if (decision.action === 'Exclude') {
        next[key] = compact({
          table: row.table,
          sourceId: row.sourceId,
          action: 'Exclude',
          reason: decision.reason.trim(),
          exclusionDisposition: decision.disposition,
        });
        continue;
      }
      // In a shift group, the report and fee slots follow their own suggestion (close field or kept as evidence).
      const rowAction =
        decision.action === 'CountedSession' && suggestion && suggestion.action !== 'CountedSession'
          ? suggestion.action
          : decision.action;
      if (rowAction === 'Exclude') {
        next[key] = compact({ ...suggestion!, table: row.table, sourceId: row.sourceId });
        continue;
      }
      const date = rowDate(row.record);
      const targetValue = base?.targetValue ?? suggestion?.targetValue ?? null;
      const reason =
        targetValue !== null &&
        base?.targetValue === undefined &&
        suggestion?.targetValue !== undefined
          ? `${decision.reason.trim()} ${suggestion?.reason ?? ''}`.slice(0, 1000)
          : decision.reason.trim();
      next[key] = compact({
        ...(base?.action === 'Exclude' ? {} : base),
        table: row.table,
        sourceId: row.sourceId,
        action: rowAction,
        reason,
        accountId: decision.accountId || base?.accountId || null,
        exclusionDisposition: null,
        targetValue,
        productId: base?.productId ?? suggestion?.productId ?? null,
        field: base?.field ?? suggestion?.field ?? null,
        operatorId: decision.operatorId || base?.operatorId || null,
        historyComplete: decision.historyComplete,
        startsAt:
          needsTimes && rowAction === 'CountedSession'
            ? `${date}T${decision.start}:00`
            : (base?.startsAt ?? null),
        endsAt:
          needsTimes && rowAction === 'CountedSession'
            ? `${date}T${decision.end}:00`
            : (base?.endsAt ?? null),
      });
    }
    onApply({ ...next, ...numberShifts(rows, { ...decided, ...next }) });
    setConfirmed(false);
  };
  return (
    <section aria-labelledby="go-live-groups" className="flex flex-col gap-stack-md">
      <h3 id="go-live-groups" className="type-section-title">
        Decidir por grupo
      </h3>
      <p>
        {groups.length} grupos de registros operacionais · {pending} registros ainda sem decisão.
        Cada grupo reúne registros da mesma conta e do mesmo tipo (ou produto). Uma decisão vale
        para todos os registros do grupo, ou só para o período escolhido; exceções podem ser
        ajustadas registro a registro abaixo.
      </p>
      <FormField
        label="Filtrar grupos"
        helper="Por conta, tipo, produto ou situação, como aparecem na lista."
      >
        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
      </FormField>
      <ul className="flex flex-col gap-stack-sm">
        {groups.slice(page * 20, page * 20 + 20).map((group) => {
          const settled = group.rows.filter(
            (row) => decided[`${row.table}:${row.sourceId}`]?.action,
          ).length;
          const blocked = group.rows.filter((row) =>
            blocking.has(`${row.table}:${row.sourceId}`),
          ).length;
          const dates = group.rows
            .map((row) => rowDate(row.record))
            .filter(Boolean)
            .sort();
          return (
            <li
              key={group.key}
              className="flex flex-col gap-stack-xs border-b border-border-default pb-2"
            >
              <span className="break-words">
                <strong>{sourceTableLabels[group.table] ?? group.table}</strong> · {group.label}
              </span>
              <span className="text-text-muted">
                {group.rows.length} registros
                {dates.length > 0 && ` · ${dates[0]} a ${dates[dates.length - 1]}`} · {settled} com
                decisão · {blocked} com pendência na prévia
              </span>
              <Button
                disabled={disabled}
                onClick={() => {
                  setOpen(group.key);
                  setDecision(emptyDecision);
                  setConfirmed(false);
                }}
              >
                Decidir este grupo
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
          Grupos anteriores
        </Button>
        <Button disabled={(page + 1) * 20 >= groups.length} onClick={() => setPage(page + 1)}>
          Próximos grupos
        </Button>
      </div>
      {selected && (
        <fieldset disabled={disabled} className="flex flex-col gap-stack-md">
          <legend className="break-words">
            Decisão para {sourceTableLabels[selected.table] ?? selected.table} · {selected.label}
          </legend>
          <Picker
            label="Destino do grupo"
            value={decision.action}
            options={(groupActions[selected.table] ?? ['Exclude']).map((value) => ({
              value,
              label:
                selected.table === 'TblEstoque' && value === 'CountedSession'
                  ? 'Turno contado (contagem, relatório e taxas do dia)'
                  : (actionLabels[value] ?? value),
            }))}
            onChange={(action) => update({ action })}
          />
          {decision.action === 'Exclude' && (
            <Picker
              label="Tratamento da exclusão do grupo"
              value={decision.disposition}
              options={dispositionOptions}
              onChange={(disposition) => update({ disposition })}
            />
          )}
          <FormField label="Motivo e evidência do grupo">
            <Textarea
              value={decision.reason}
              onChange={(e) => update({ reason: e.target.value })}
            />
          </FormField>
          {needsHistory && (
            <>
              <Picker
                label={
                  needsTimes
                    ? 'Quem estava com o caixa (custódia comprovada)'
                    : 'Quem registrou (operador)'
                }
                value={decision.operatorId}
                options={operatorOptions}
                onChange={(operatorId) => update({ operatorId })}
              />
              {selected.table === 'TblLancamentos' && (
                <Picker
                  label="Conta de destino (opcional)"
                  value={decision.accountId}
                  options={accountOptions}
                  onChange={(accountId) => update({ accountId })}
                />
              )}
              <p>
                Cada dia contado do caixa recebe o número do turno em ordem de data (1, 2, 3…); o
                relatório, as taxas e os movimentos do caixa no mesmo dia usam esse número.
              </p>
              {needsTimes && (
                <>
                  <FormField label="Hora de início do turno (horário da filial)">
                    <TimeField
                      value={decision.start}
                      onValueChange={(start) => update({ start })}
                    />
                  </FormField>
                  <FormField label="Hora de fim do turno (horário da filial)">
                    <TimeField value={decision.end} onValueChange={(end) => update({ end })} />
                  </FormField>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={decision.historyComplete}
                  onChange={(e) => update({ historyComplete: e.target.checked })}
                />{' '}
                Confirmo a integridade do histórico, a custódia e os limites destes registros.
              </label>
            </>
          )}
          <FormField label="A partir de" optional>
            <DateField
              value={asCalendarDate(decision.from)}
              today={asCalendarDate(today)!}
              onValueChange={(value) => update({ from: value ?? '' })}
            />
          </FormField>
          <FormField label="Até" optional>
            <DateField
              value={asCalendarDate(decision.to)}
              today={asCalendarDate(today)!}
              onValueChange={(value) => update({ to: value ?? '' })}
            />
          </FormField>
          <p>
            {target.length} de {selected.rows.length} registros deste grupo receberão esta decisão
            no rascunho. Nada é salvo no servidor até você salvar o mapeamento.
          </p>
          {needsTimes && (
            <Notice kind="info" title="A custódia não vem do Access">
              Informe quem estava com o caixa e o horário somente quando a lotérica confirmar. Sem
              essa confirmação, exclua o período como evidência e conte o caixa na abertura.
            </Notice>
          )}
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{' '}
            Conferi o grupo, o período e a quantidade de registros.
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!ready} onClick={apply}>
              Aplicar a {target.length} registros
            </Button>
            <Button onClick={() => setOpen('')}>Fechar grupo</Button>
          </div>
        </fieldset>
      )}
      <CloseRest rows={rows} decided={decided} disabled={disabled} onApply={onApply} />
    </section>
  );
}

const operationalTables = new Set(Object.keys(groupActions));

/** Closes every operational row still without a decision as reviewed evidence, in one explicit step. */
function CloseRest({
  rows,
  decided,
  disabled,
  onApply,
}: {
  rows: readonly SourceRow[];
  decided: Record<string, RequestGoLiveResolutionJson>;
  disabled: boolean;
  onApply: (next: Record<string, RequestGoLiveResolutionJson>) => void;
}) {
  const [reason, setReason] = useState('');
  const [disposition, setDisposition] = useState('OutsideScope');
  const [confirmed, setConfirmed] = useState(false);
  const rest = rows.filter(
    (row) => operationalTables.has(row.table) && !decided[`${row.table}:${row.sourceId}`]?.action,
  );
  return (
    <details>
      <summary>Encerrar o restante sem decisão ({rest.length} registros)</summary>
      <fieldset disabled={disabled || rest.length === 0} className="flex flex-col gap-stack-md">
        <p>
          Os registros operacionais que ainda não têm decisão ficam guardados como evidência e não
          criam movimento. Use depois de decidir o que entra na implantação.
        </p>
        <Picker
          label="Tratamento do restante"
          value={disposition}
          options={dispositionOptions}
          onChange={(value) => {
            setDisposition(value);
            setConfirmed(false);
          }}
        />
        <FormField label="Motivo do restante">
          <Textarea
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setConfirmed(false);
            }}
          />
        </FormField>
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />{' '}
          Conferi que estes {rest.length} registros ficam fora da implantação.
        </label>
        <Button
          disabled={!confirmed || !reason.trim()}
          onClick={() => {
            onApply(
              Object.fromEntries(
                rest.map((row) => [
                  `${row.table}:${row.sourceId}`,
                  compact({
                    table: row.table,
                    sourceId: row.sourceId,
                    action: 'Exclude',
                    reason: reason.trim(),
                    exclusionDisposition: disposition,
                  }),
                ]),
              ),
            );
            setConfirmed(false);
          }}
        >
          Encerrar {rest.length} registros como evidência
        </Button>
      </fieldset>
    </details>
  );
}

/** What still blocks activation, counted by kind, with the first message of each kind. */
export function BlockingSummary({
  issues,
  onShow,
}: {
  issues: ResponseGoLiveImportJson['preview'] extends infer P
    ? P extends { issues: infer I }
      ? I
      : never
    : never;
  onShow: (code: string) => void;
}) {
  // One line per distinct message: the same code can mean different missing fields.
  const byCode = new Map<string, { count: number; message: string }>();
  for (const issue of issues) {
    const key = `${issue.code}\u0000${issue.message}`;
    const entry = byCode.get(key) ?? { count: 0, message: issue.message };
    entry.count += 1;
    byCode.set(key, entry);
  }
  if (byCode.size === 0)
    return (
      <Notice kind="success" title="Nada bloqueia a ativação desta prévia.">
        Confira a comparação e os destinos antes de confirmar.
      </Notice>
    );
  return (
    <section aria-labelledby="go-live-blocking" className="flex flex-col gap-stack-sm">
      <h3 id="go-live-blocking" className="type-section-title">
        O que ainda bloqueia ({issues.length})
      </h3>
      <ul className="flex flex-col gap-stack-sm">
        {[...byCode.entries()]
          .sort((a, b) => b[1].count - a[1].count)
          .map(([code, entry]) => (
            <li
              key={code}
              className="flex flex-col gap-stack-xs border-b border-border-default pb-2"
            >
              <span>
                <strong>{entry.count}</strong> · {entry.message}
              </span>
              <Button onClick={() => onShow(entry.message)}>Mostrar estes registros</Button>
            </li>
          ))}
      </ul>
    </section>
  );
}
