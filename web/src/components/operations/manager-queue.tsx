'use client';

import { useState } from 'react';
import {
  useGetReportManagerQueue,
  useGetSetting,
  useGetOperatorLinkRequest,
  useGetReportMonthlyReconciliationYearMonth,
  useGetReportPersonalDifferences,
} from '@loto/api/queries';
import {
  formatSignedBrlWire,
  formatDecimal,
  dailyCloseStatusLabels,
  parseCalendarDate,
  addDays,
  formatDate,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { FormField } from '@/components/ui/form-field';
import { DateField } from '@/components/ui/date-picker';
import { SessionBatch } from './session-batch';
import { OpeningResponsibility } from './opening-responsibility';
import { AuditInstant } from '@/client/format/audit-instant';

export function ManagerQueue({
  today,
  selectedDate,
  selectedPerson = '',
}: {
  today: string;
  selectedDate: string;
  selectedPerson?: string;
}) {
  const { snapshot } = useSession();
  // A role guard precedes mounting hooks, including direct navigation and foreground role changes.
  if (snapshot.branch?.role !== 'Manager' && snapshot.branch?.role !== 'Admin')
    return <Notice kind="neutral" title="Seu perfil não permite acessar esta página." />;
  return <QueueContent today={today} selectedDate={selectedDate} selectedPerson={selectedPerson} />;
}

function QueueContent({
  today,
  selectedDate,
  selectedPerson,
}: {
  today: string;
  selectedDate: string;
  selectedPerson: string;
}) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const base = `/f/${snapshot.branch!.id}`;
  const [date, setDate] = useState(
    parseCalendarDate(selectedDate) && selectedDate <= today ? selectedDate : today,
  );
  const [dateInvalid, setDateInvalid] = useState(false);
  const [confirmations, setConfirmations] = useState<Record<string, string>>({});
  function confirm(key: string, detail: string) {
    setConfirmations((previous) => ({ ...previous, [key]: detail }));
  }
  const queue = useGetReportManagerQueue({ Date: date }, { request: { client } });
  const settings = useGetSetting({ request: { client } });
  const [linkPage, setLinkPage] = useState(1);
  const [differencePage, setDifferencePage] = useState(1);
  const [personFilter, setPersonFilter] = useState(
    /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(selectedPerson) ? selectedPerson : '',
  );
  const links = useGetOperatorLinkRequest(
    { Status: 'Pending', Page: linkPage, PageSize: 20 },
    { request: { client } },
  );
  const reconciliation = useGetReportMonthlyReconciliationYearMonth(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)),
    { request: { client } },
  );
  const differences = useGetReportPersonalDifferences(
    {
      Year: Number(today.slice(0, 4)),
      Month: Number(today.slice(5, 7)),
      AsOfDate: today,
      OperatorId: personFilter || undefined,
      Page: differencePage,
      PageSize: 100,
    },
    { request: { client } },
  );
  function changeDate(value: string) {
    if (!parseCalendarDate(value) || value > today) return;
    setDateInvalid(false);
    setDate(value);
    updateAddress(value, personFilter);
  }
  function updateAddress(day: string, person: string) {
    const params = new URLSearchParams(window.location.search);
    params.set('data', day);
    if (person) params.set('pessoa', person);
    else params.delete('pessoa');
    window.history.replaceState(window.history.state, '', `${base}/gestao/fila?${params}`);
  }
  function filterPerson(id: string) {
    setPersonFilter(id);
    setDifferencePage(1);
    updateAddress(date, id);
  }
  const data = queue.data?.data;
  const closeHref = (id: string, status: string) =>
    `${base}/${status === 'Submitted' || status === 'Approved' ? 'gestao/conferencia' : 'fechamentos'}/${id}${status === 'Rejected' ? '/correcao' : ''}`;
  return (
    <div className="flex flex-col gap-stack-lg">
      {Object.entries(confirmations).map(([key, detail]) => (
        <Notice key={key} kind="success" title="Operação confirmada.">
          {detail}
        </Notice>
      ))}
      <div className="flex flex-wrap items-end gap-inline-md">
        <Button
          disabled={date === '0001-01-01'}
          onClick={() => changeDate(addDays(parseCalendarDate(date)!, -1))}
        >
          Dia anterior
        </Button>
        <FormField
          label="Dia da fila"
          error={dateInvalid ? 'Informe uma data válida até hoje na filial.' : undefined}
        >
          <DateField
            value={parseCalendarDate(date)}
            today={parseCalendarDate(today)}
            max={parseCalendarDate(today)}
            onInvalidChange={setDateInvalid}
            onValueChange={(value) => {
              if (value && value <= today) changeDate(value);
              else setDateInvalid(true);
            }}
          />
        </FormField>
        <Button
          disabled={date >= today}
          onClick={() => changeDate(addDays(parseCalendarDate(date)!, 1))}
        >
          Próximo dia
        </Button>
      </div>
      <p>
        {formatDate(parseCalendarDate(date)!)}
        {date === today ? ' (hoje na filial)' : ''}
      </p>
      {settings.isError ? (
        <Notice
          kind="warning"
          title="Não foi possível verificar a data de bloqueio."
          messages={settings.error.errorMessages}
          actions={<Button onClick={() => void settings.refetch()}>Verificar bloqueio</Button>}
        />
      ) : settings.data ? (
        <p>Data de bloqueio: {settings.data.data.lockDate.slice(0, 10)}</p>
      ) : (
        <p>Verificando bloqueio…</p>
      )}
      {queue.isError && (
        <Notice
          kind="danger"
          title="Não foi possível verificar a fila."
          messages={queue.error.errorMessages}
          actions={<Button onClick={() => void queue.refetch()}>Tentar novamente</Button>}
        />
      )}
      {data && queue.isFetching && (
        <p role="status">Atualizando fila… As decisões aguardam esta verificação.</p>
      )}
      {!data ? (
        !queue.isError && <p role="status">Carregando fila…</p>
      ) : (
        <>
          {(data.backlog.submittedCount > 0 ||
            data.backlog.rejectedCount > 0 ||
            data.backlog.draftCount > 0) && (
            <Notice kind="warning" title="Dias anteriores com fechamentos pendentes">
              <p>
                {data.backlog.submittedCount} enviados · {data.backlog.rejectedCount} rejeitados ·{' '}
                {data.backlog.draftCount} em rascunho
              </p>
              {data.backlog.oldestPendingDate && (
                <Button onClick={() => changeDate(data.backlog.oldestPendingDate!.slice(0, 10))}>
                  Ver dia mais antigo
                </Button>
              )}
            </Notice>
          )}
          {Array.from(
            new Set(
              data.closes.filter((row) => row.status === 'Submitted').map((row) => row.accountId),
            ),
          ).map((accountId) => {
            const rows = data.closes.filter(
              (row) => row.status === 'Submitted' && row.accountId === accountId,
            );
            return rows.length > 1 ? (
              <SessionBatch
                key={accountId}
                ids={rows.map((row) => row.dailyCloseId)}
                accountName={rows[0]!.accountName}
                refreshing={queue.isFetching || queue.isError}
                onConfirmed={() =>
                  confirm(
                    `batch:${date}:${rows.map((row) => row.dailyCloseId).join(':')}`,
                    `Aprovação de ${rows.length} turnos · ${rows[0]!.accountName} · ${formatDate(parseCalendarDate(date)!)}.`,
                  )
                }
              />
            ) : null;
          })}
          {(['Submitted', 'Rejected'] as const).map((status) => (
            <section key={status} className="flex flex-col gap-stack-sm">
              <h2 className="type-section-title">
                {status === 'Submitted'
                  ? 'Pendências de aprovação'
                  : 'Rejeitados / precisam de correção'}{' '}
                · {data.closes.filter((x) => x.status === status).length}
              </h2>
              {data.closes
                .filter((x) => x.status === status)
                .map((row) => (
                  <article
                    key={row.dailyCloseId}
                    className="rounded-panel border border-border-default p-4"
                  >
                    <ButtonLink
                      id={`close-${row.dailyCloseId}`}
                      href={closeHref(row.dailyCloseId, row.status) as never}
                    >
                      {row.accountName} · {status === 'Submitted' ? 'Conferir' : 'Abrir correção'}
                    </ButtonLink>
                    <p>
                      Contado por {row.recordedByUserName ?? 'indisponível'} · Enviado por{' '}
                      {row.submittedByUserName ?? 'ainda não'}
                    </p>
                    <p>
                      {row.varianceValue == null
                        ? 'Diferença indisponível'
                        : formatSignedBrlWire(row.varianceValue)}
                    </p>
                  </article>
                ))}
              {data.closes.every((x) => x.status !== status) && (
                <p>Nenhum fechamento nesta situação.</p>
              )}
            </section>
          ))}
          <section>
            <h2 className="type-section-title">Não enviados · {data.notSubmitted.length}</h2>
            {data.notSubmitted.map((row) => (
              <p key={`${row.accountId}:${row.operatorId}`}>
                <ButtonLink
                  href={
                    (row.dailyCloseId
                      ? closeHref(row.dailyCloseId, row.status ?? 'Draft')
                      : `${base}/fechamentos/abrir?conta=${row.accountId}`) as never
                  }
                >
                  {row.accountName} · {row.operatorName} ·{' '}
                  {row.status ? dailyCloseStatusLabels[row.status] : 'sem fechamento aberto'}
                </ButtonLink>
              </p>
            ))}
          </section>
          <section>
            <h2 className="type-section-title">Exceções de diferença de caixa</h2>
            <p>
              Total do dia: {formatSignedBrlWire(data.totalVariance)} · Média:{' '}
              {`${data.meanVariance < 0 ? '−' : data.meanVariance > 0 ? '+' : ''}R$\u00a0${formatDecimal(Math.abs(data.meanVariance))}`}
            </p>
            {[...data.closes]
              .filter((x) => x.varianceValue != null && x.varianceValue !== 0)
              .sort(
                (a, b) =>
                  Number(a.status === 'Approved') - Number(b.status === 'Approved') ||
                  Math.abs(b.varianceValue!) - Math.abs(a.varianceValue!),
              )
              .map((row) => (
                <p key={row.dailyCloseId}>
                  <ButtonLink href={closeHref(row.dailyCloseId, row.status) as never}>
                    {row.accountName} · {formatSignedBrlWire(row.varianceValue!)}
                  </ButtonLink>
                </p>
              ))}
          </section>
          <section>
            <h2 className="type-section-title">Bloqueios do fechamento mensal</h2>
            {reconciliation.isError ? (
              <Notice
                kind="warning"
                title="Não foi possível verificar os bloqueios do mês."
                messages={reconciliation.error.errorMessages}
                actions={
                  <Button onClick={() => void reconciliation.refetch()}>Verificar bloqueios</Button>
                }
              />
            ) : reconciliation.data ? (
              <>
                <p>
                  {reconciliation.data.data.lockReady
                    ? 'Pronto para bloquear'
                    : `${reconciliation.data.data.blockers.length} bloqueios`}
                </p>
                {reconciliation.data.data.blockers.map((blocker, index) => (
                  <p key={index}>
                    {blocker.accountName ?? 'Filial'} · Dia {blocker.day} · {blocker.type}
                    {blocker.dailyCloseId ? (
                      <ButtonLink
                        href={
                          closeHref(blocker.dailyCloseId, blocker.closeStatus ?? 'Draft') as never
                        }
                      >
                        Resolver fechamento
                      </ButtonLink>
                    ) : blocker.accountId ? (
                      <ButtonLink
                        href={
                          `${base}/transacoes?conta=${blocker.accountId}&status=Draft&mine=false&data=${date.slice(0, 8)}${String(blocker.day).padStart(2, '0')}` as never
                        }
                      >
                        Ver movimentações pendentes
                      </ButtonLink>
                    ) : null}
                  </p>
                ))}
              </>
            ) : (
              <p>Verificando bloqueios…</p>
            )}
          </section>
          <section>
            <h2 className="type-section-title">
              Transações em rascunho · {data.unlockedDraftTransactionCount}
            </h2>
            <ButtonLink href={`${base}/transacoes?status=Draft&data=${date}&mine=false` as never}>
              Ver rascunhos
            </ButtonLink>
          </section>
          <section>
            <h2 className="type-section-title">
              Solicitações de vínculo · {data.pendingOperatorLinkRequestCount}
            </h2>
            {links.isError ? (
              <Notice
                kind="warning"
                title="Não foi possível ler as solicitações."
                messages={links.error.errorMessages}
                actions={<Button onClick={() => void links.refetch()}>Tentar novamente</Button>}
              />
            ) : (
              <p>
                A resolução individual das solicitações será disponibilizada na etapa de cadastro.
              </p>
            )}
          </section>
          {links.data && !links.isError && (
            <section>
              {links.data.data.items.map((row) => (
                <p key={row.id}>
                  {row.userName} · Solicitado em <AuditInstant value={row.createdAt} />
                </p>
              ))}
              <Button disabled={linkPage <= 1} onClick={() => setLinkPage(linkPage - 1)}>
                Solicitações anteriores
              </Button>
              <Button
                disabled={linkPage * 20 >= links.data.data.totalCount}
                onClick={() => setLinkPage(linkPage + 1)}
              >
                Próximas solicitações
              </Button>
            </section>
          )}
          <section>
            <h2 className="type-section-title">Limite de faltas atingido</h2>
            {data.personalDifferences.people
              .filter((x) => x.currentThresholdAlert)
              .map((person, index) => (
                <p key={person.operatorId ?? index}>
                  {person.operatorName ?? 'Pessoa não identificada'} · Faltas{' '}
                  {formatSignedBrlWire(person.shortage)} · Sobras{' '}
                  {formatSignedBrlWire(person.overage)} · {person.sourceCount} ocorrências
                  {person.operatorId && (
                    <Button
                      variant="text"
                      onClick={() => filterPerson(person.operatorId!)}
                      aria-label={`Ver diferenças de ${person.operatorName ?? 'pessoa selecionada'}`}
                    >
                      Ver diferenças da pessoa
                    </Button>
                  )}
                </p>
              ))}
            {differences.isError && (
              <Notice
                kind="warning"
                title="Não foi possível ler todas as diferenças pessoais."
                messages={differences.error.errorMessages}
                actions={
                  <Button onClick={() => void differences.refetch()}>Atualizar diferenças</Button>
                }
              />
            )}
            {personFilter && (
              <div>
                <p role="status">Exibindo as diferenças da pessoa selecionada.</p>
                <Button variant="text" onClick={() => filterPerson('')}>
                  Ver todos os responsáveis
                </Button>
              </div>
            )}
            {differences.data && (
              <>
                <p>
                  Página {differences.data.data.page} · {differences.data.data.totalCount} origens
                </p>
                {differences.data.data.entries.map((row) => (
                  <p key={`${row.sourceKind}:${row.sourceId}`}>
                    <ButtonLink href={`${base}/fechamentos/${row.sessionId}` as never}>
                      {row.sourceDate.slice(0, 10)} · {formatSignedBrlWire(row.sourceSignedAmount)}
                    </ButtonLink>
                  </p>
                ))}
                <Button
                  disabled={differencePage <= 1}
                  onClick={() => setDifferencePage(differencePage - 1)}
                >
                  Diferenças anteriores
                </Button>
                <Button
                  disabled={
                    differencePage * differences.data.data.pageSize >=
                    differences.data.data.totalCount
                  }
                  onClick={() => setDifferencePage(differencePage + 1)}
                >
                  Próximas diferenças
                </Button>
              </>
            )}
            <p>Diferenças não geram desconto automático.</p>
          </section>
          <section>
            <h2 className="type-section-title">Custódia dos caixas</h2>
            {data.custody.openSessions.map((row) => (
              <p key={row.sessionId}>
                <ButtonLink href={`${base}/fechamentos/${row.sessionId}` as never}>
                  {row.accountName} · {row.custodianOperatorName ?? 'Responsável indisponível'}
                  {row.startedBeforeToday ? ' · Turno de dia anterior' : ''}
                </ButtonLink>
              </p>
            ))}
            <p>
              {data.custody.pendingHandovers.length} passagens pendentes ·{' '}
              {data.custody.unresolvedMappingIssueCount} históricos a esclarecer
            </p>
            {data.custody.openingDiscrepanciesAwaitingAttribution.map((row) => (
              <ResponsibilityDisclosure
                key={row.openingDiscrepancyId}
                id={row.openingDiscrepancyId}
                label={row.accountName}
                today={today}
                refreshing={queue.isFetching || queue.isError}
                onConfirmed={() =>
                  confirm(
                    `responsibility:${row.openingDiscrepancyId}`,
                    `Responsabilidade da abertura · ${row.accountName} · ${formatDate(parseCalendarDate(row.date.slice(0, 10))!)}.`,
                  )
                }
              />
            ))}
          </section>
        </>
      )}
    </div>
  );
}

function ResponsibilityDisclosure({
  id,
  label,
  today,
  refreshing,
  onConfirmed,
}: {
  id: string;
  label: string;
  today: string;
  refreshing: boolean;
  onConfirmed: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <Button onClick={() => setOpen(!open)}>{label} · Conferir responsabilidade</Button>
      {open && (
        <OpeningResponsibility
          id={id}
          today={today}
          refreshing={refreshing}
          onConfirmed={onConfirmed}
        />
      )}
    </section>
  );
}
