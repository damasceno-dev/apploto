'use client';

import { SetupChecklist } from '@/components/team/setup-checklist';
import { useRef, useState, type ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import type { ResponseOperatorLinkRequestJson } from '@loto/api';
import {
  useGetReportManagerQueue,
  useGetSetting,
  useGetOperatorLinkRequest,
  useGetReportMonthlyReconciliationYearMonth,
  useGetReportPersonalDifferences,
} from '@loto/api/queries';
import {
  formatSignedBrlWire,
  dailyCloseStatusLabels,
  formatBrlWire,
  parseCalendarDate,
  formatDate,
  formatLongDate,
  monthlyReconciliationBlockerTypeLabels,
} from '@loto/core';
import { useWide } from '@/components/ui/use-media-query';
import {
  GroupedList,
  GroupedListItem,
  Table,
  TableBody,
  TableHead,
  TableScroll,
  Td,
  Th,
  Tr,
} from '@/components/ui/table';
import { ScreenHeader } from '@/components/shell/screen-header';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { lockDateText } from '@/lib/lock-date';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { DayStepper } from '@/components/ui/date-picker';
import { Pagination } from '@/components/ui/pagination';
import { EmptyState } from '@/components/ui/empty-state';
import { FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import { monthLabel, signedMoneyOf } from '@/components/reports/report-kit';
import { SessionBatch } from './session-batch';
import { OpeningResponsibility } from './opening-responsibility';
import { AuditInstant } from '@/client/format/audit-instant';
import { ResolveDialog } from '@/components/team/link-requests';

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
  const wide = useWide();
  const [date, setDate] = useState(
    parseCalendarDate(selectedDate) && selectedDate <= today ? selectedDate : today,
  );
  const [confirmations, setConfirmations] = useState<Record<string, string>>({});
  function confirm(key: string, detail: string) {
    setConfirmations((previous) => ({ ...previous, [key]: detail }));
  }
  const queue = useGetReportManagerQueue({ Date: date }, { request: { client } });
  const settings = useGetSetting({ request: { client } });
  const [linkPage, setLinkPage] = useState(1);
  const [resolving, setResolving] = useState<ResponseOperatorLinkRequestJson | null>(null);
  const [differencePage, setDifferencePage] = useState(1);
  const [personFilter, setPersonFilter] = useState(
    /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(selectedPerson) ? selectedPerson : '',
  );
  const links = useGetOperatorLinkRequest(
    { Status: 'Pending', Page: linkPage, PageSize: 20 },
    { query: { placeholderData: keepPreviousData }, request: { client } },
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
    {
      query: {
        // Another page of the same person keeps the rows; another person never shows these.
        placeholderData: (previous, query) => {
          const params = query?.queryKey[1] as { OperatorId?: string } | undefined;
          return params?.OperatorId === (personFilter || undefined) ? previous : undefined;
        },
      },
      request: { client },
    },
  );
  function changeDate(value: string) {
    if (!parseCalendarDate(value) || value > today) return;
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
  const alerts = data?.personalDifferences.people.filter((x) => x.currentThresholdAlert) ?? [];
  const linksHeading = useRef<HTMLHeadingElement>(null);
  const shortageHeading = useRef<HTMLHeadingElement>(null);
  const closeHref = (id: string, status: string) =>
    `${base}/${status === 'Submitted' || status === 'Approved' ? 'gestao/conferencia' : 'fechamentos'}/${id}${status === 'Rejected' ? '/correcao' : ''}`;
  return (
    <div className="flex flex-col gap-stack-lg">
      {Object.entries(confirmations).map(([key, detail]) => (
        <Notice key={key} kind="success" title="Operação confirmada.">
          {detail}
        </Notice>
      ))}
      <SetupChecklist year={Number(today.slice(0, 4))} />
      {resolving ? <ResolveDialog request={resolving} onClose={() => setResolving(null)} /> : null}
      <ScreenHeader
        context={
          <>
            {formatLongDate(parseCalendarDate(date)!)}
            {date === today ? ' (hoje na filial)' : ''} ·{' '}
            {settings.data
              ? lockDateText(settings.data.data.lockDate)
              : settings.isError
                ? 'data de bloqueio não verificada'
                : 'verificando bloqueio…'}
          </>
        }
        actions={
          <div className="flex flex-wrap items-start gap-inline-md">
            <ButtonLink variant="secondary" href={`${base}/relatorios/dashboard` as never}>
              Dashboard
            </ButtonLink>
            <ButtonLink
              variant="secondary"
              href={`${base}/gestao/turnos/registrar?data=${date}` as never}
            >
              Registrar turno esquecido
            </ButtonLink>
            <DayStepper
              label="Dia da fila"
              value={parseCalendarDate(date)!}
              today={parseCalendarDate(today)}
              max={parseCalendarDate(today)}
              onValueChange={changeDate}
            />
          </div>
        }
      />
      {settings.isError ? (
        <Notice
          kind="warning"
          title="Não foi possível verificar a data de bloqueio."
          messages={settings.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void settings.refetch()}>
              Verificar bloqueio
            </Button>
          }
        />
      ) : null}
      {queue.isError && (
        <Notice
          kind="danger"
          title="Não foi possível verificar a fila."
          messages={queue.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void queue.refetch()}>
              Tentar novamente
            </Button>
          }
        />
      )}
      {data && queue.isFetching && (
        <p role="status">Atualizando fila… As decisões aguardam esta verificação.</p>
      )}
      {!data ? (
        !queue.isError && (
          <LoadingRegion
            loading
            label="Carregando fila…"
            skeleton={
              <div className="flex flex-col gap-stack-sm rounded-panel border border-border-default bg-surface-default p-inset-panel">
                {[0, 1, 2, 3].map((index) => (
                  <Skeleton key={index} className="w-full" />
                ))}
              </div>
            }
          />
        )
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
                <Button
                  variant="secondary"
                  onClick={() => changeDate(data.backlog.oldestPendingDate!.slice(0, 10))}
                >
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
          {data.notSubmitted.length === 0 &&
          !data.closes.some((row) => row.status !== 'Approved') ? (
            <EmptyState kind="all-clear" statement="Tudo certo — nada pendente de aprovação." />
          ) : null}
          {(['Submitted', 'Rejected'] as const).map((status) => {
            const rows = data.closes.filter((x) => x.status === status);
            const action = status === 'Submitted' ? 'Conferir' : 'Abrir correção';
            const title =
              status === 'Submitted'
                ? 'Pendências de aprovação'
                : 'Rejeitados / precisam de correção';
            const difference = (row: (typeof rows)[number]) =>
              row.varianceValue == null
                ? 'Diferença indisponível'
                : formatSignedBrlWire(row.varianceValue);
            const link = (row: (typeof rows)[number]) => (
              <ButtonLink
                variant="text"
                id={`close-${row.dailyCloseId}`}
                data-row-link=""
                className={wide ? undefined : listLink}
                aria-label={`${row.accountName} · ${action}`}
                href={closeHref(row.dailyCloseId, row.status) as never}
              >
                {wide ? action : `${row.accountName} · ${action}`}
              </ButtonLink>
            );
            return (
              <section key={status} className="flex flex-col gap-stack-sm">
                <h2 className="type-section-title">
                  {title} · {rows.length}
                </h2>
                {rows.length === 0 ? (
                  <p>
                    {status === 'Submitted'
                      ? 'Nenhum fechamento aguardando aprovação neste dia.'
                      : 'Nenhum fechamento rejeitado neste dia.'}
                  </p>
                ) : wide ? (
                  <TableScroll label={`${title}, role horizontalmente`}>
                    <Table caption={title}>
                      <TableHead>
                        <tr>
                          <Th>Conta</Th>
                          <Th>Contado por</Th>
                          <Th>Enviado por</Th>
                          <Th>Enviado em</Th>
                          {status === 'Rejected' ? <Th>Situação</Th> : null}
                          <Th align="end">Diferença</Th>
                          <Th action>Abrir</Th>
                        </tr>
                      </TableHead>
                      <TableBody>
                        {rows.map((row) => (
                          <Tr key={row.dailyCloseId} href={closeHref(row.dailyCloseId, row.status)}>
                            <Td>{row.accountName}</Td>
                            <Td>{row.recordedByUserName ?? 'indisponível'}</Td>
                            <Td>{row.submittedByUserName ?? 'ainda não'}</Td>
                            <Td>
                              {row.submittedAt ? <AuditInstant value={row.submittedAt} /> : '—'}
                            </Td>
                            {status === 'Rejected' ? (
                              <Td>
                                <StatusBadge domain="daily-close-status" value={row.status} />
                              </Td>
                            ) : null}
                            <Td align="end">{difference(row)}</Td>
                            <Td action>{link(row)}</Td>
                          </Tr>
                        ))}
                      </TableBody>
                    </Table>
                  </TableScroll>
                ) : (
                  <GroupedList label={title}>
                    {rows.map((row) => (
                      <GroupedListItem
                        key={row.dailyCloseId}
                        primary={link(row)}
                        secondary={
                          <>
                            Contado por {row.recordedByUserName ?? 'indisponível'} · Enviado por{' '}
                            {row.submittedByUserName ?? 'ainda não'}
                            <br />
                            {row.submittedAt ? (
                              <>
                                Enviado em <AuditInstant value={row.submittedAt} /> ·{' '}
                              </>
                            ) : null}
                            {difference(row)}
                          </>
                        }
                        trailing={
                          status === 'Rejected' ? (
                            <StatusBadge domain="daily-close-status" value={row.status} />
                          ) : undefined
                        }
                      />
                    ))}
                  </GroupedList>
                )}
              </section>
            );
          })}
          <section className="flex flex-col gap-stack-sm">
            <h2 className="type-section-title">Não enviados · {data.notSubmitted.length}</h2>
            {data.notSubmitted.length === 0 ? (
              <p>Nenhum turno sem envio neste dia.</p>
            ) : (
              <QueueRows
                label="Não enviados"
                wide={wide}
                rows={data.notSubmitted.map((row) => {
                  const action = row.dailyCloseId ? 'Abrir fechamento' : 'Abrir o dia';
                  const name = `${row.accountName} · ${row.operatorName} · ${row.status ? dailyCloseStatusLabels[row.status] : 'sem fechamento aberto'}`;
                  return {
                    key: `${row.accountId}:${row.operatorId}`,
                    cells: [
                      row.accountName,
                      row.operatorName,
                      row.status ? (
                        <StatusBadge domain="daily-close-status" value={row.status} />
                      ) : (
                        <FeedbackBadge kind="neutral">Sem fechamento aberto</FeedbackBadge>
                      ),
                    ],
                    href: row.dailyCloseId
                      ? closeHref(row.dailyCloseId, row.status ?? 'Draft')
                      : `${base}/fechamentos/abrir?conta=${row.accountId}`,
                    action,
                    name,
                  };
                })}
                columns={['Conta', 'Operador', 'Situação']}
              />
            )}
          </section>
          <section className="flex flex-col gap-stack-sm">
            <h2 className="type-section-title">Exceções de diferença de caixa</h2>
            <p>
              Total do dia: {signedMoneyOf(data, 'totalVariance')} · Média:{' '}
              {signedMoneyOf(data, 'meanVariance')}
            </p>
            <p className="type-helper text-text-secondary">
              Não aprovados primeiro, maior diferença absoluta primeiro.
            </p>
            {data.closes.some((x) => x.varianceValue != null && x.varianceValue !== 0) ? (
              <QueueRows
                label="Exceções de diferença de caixa"
                wide={wide}
                columns={['Conta', 'Situação', 'Diferença']}
                end={[2]}
                rows={[...data.closes]
                  .filter((x) => x.varianceValue != null && x.varianceValue !== 0)
                  .sort(
                    (a, b) =>
                      Number(a.status === 'Approved') - Number(b.status === 'Approved') ||
                      Math.abs(b.varianceValue!) - Math.abs(a.varianceValue!),
                  )
                  .map((row) => {
                    const caption = `${row.varianceValue! < 0 ? 'Falta' : 'Sobra'} de ${formatBrlWire(Math.abs(row.varianceValue!))}`;
                    return {
                      key: row.dailyCloseId,
                      cells: [
                        row.accountName,
                        <StatusBadge key="status" domain="daily-close-status" value={row.status} />,
                        <span key="difference" className="flex flex-col">
                          {formatSignedBrlWire(row.varianceValue!)}
                          <span className="type-helper text-text-secondary">{caption}</span>
                        </span>,
                      ],
                      href: closeHref(row.dailyCloseId, row.status),
                      action: row.status === 'Submitted' ? 'Conferir' : 'Ver',
                      name: `${row.accountName} · ${formatSignedBrlWire(row.varianceValue!)}`,
                      detail: `${dailyCloseStatusLabels[row.status]} · ${caption}`,
                    };
                  })}
              />
            ) : (
              <p>Nenhuma diferença neste dia.</p>
            )}
          </section>
          <section className="flex flex-col gap-stack-sm">
            <h2 className="type-section-title">
              Bloqueios do fechamento mensal —{' '}
              {monthLabel(Number(date.slice(0, 4)), Number(date.slice(5, 7)))}
            </h2>
            {reconciliation.isError ? (
              <Notice
                kind="warning"
                title="Não foi possível verificar os bloqueios do mês."
                messages={reconciliation.error.errorMessages}
                actions={
                  <Button variant="secondary" onClick={() => void reconciliation.refetch()}>
                    Verificar bloqueios
                  </Button>
                }
              />
            ) : reconciliation.data ? (
              <>
                <p>
                  {reconciliation.data.data.lockReady
                    ? 'Pronto para bloquear'
                    : `${reconciliation.data.data.blockers.length} bloqueios`}
                </p>
                {reconciliation.data.data.blockers.length ? (
                  <QueueRows
                    label="Bloqueios do fechamento mensal"
                    wide={wide}
                    columns={['Conta', 'Dia', 'Bloqueio']}
                    rows={reconciliation.data.data.blockers.map((blocker, index) => {
                      const account = blocker.accountName ?? 'Filial';
                      const reason = monthlyReconciliationBlockerTypeLabels[blocker.type];
                      const day = `${date.slice(0, 8)}${String(blocker.day).padStart(2, '0')}`;
                      return {
                        key: String(index),
                        cells: [account, formatDate(parseCalendarDate(day)!), reason],
                        ...(blocker.dailyCloseId
                          ? {
                              href: closeHref(blocker.dailyCloseId, blocker.closeStatus ?? 'Draft'),
                              action: 'Resolver fechamento',
                            }
                          : blocker.accountId
                            ? {
                                href: `${base}/transacoes?conta=${blocker.accountId}&status=Draft&mine=false&data=${day}`,
                                action: 'Ver movimentações pendentes',
                              }
                            : {}),
                        name: `${account} · ${formatDate(parseCalendarDate(day)!)}`,
                        detail: reason,
                      };
                    })}
                  />
                ) : null}
              </>
            ) : (
              <p>Verificando bloqueios…</p>
            )}
          </section>
          <section className="flex flex-col gap-stack-sm">
            <h2 className="type-section-title">
              Transações em rascunho · {data.unlockedDraftTransactionCount}
            </h2>
            <ButtonLink
              variant="secondary"
              className="self-start"
              href={`${base}/transacoes?status=Draft&data=${date}&mine=false` as never}
            >
              Ver rascunhos
            </ButtonLink>
          </section>
          <section className="flex flex-col gap-stack-sm">
            <h2
              ref={linksHeading}
              tabIndex={-1}
              className="type-section-title outline-none focus-visible:outline-2"
            >
              Solicitações de vínculo · {data.pendingOperatorLinkRequestCount}
            </h2>
            {links.isError ? (
              <Notice
                kind="warning"
                title="Não foi possível ler as solicitações."
                messages={links.error.errorMessages}
                actions={
                  <Button variant="secondary" onClick={() => void links.refetch()}>
                    Tentar novamente
                  </Button>
                }
              />
            ) : (
              <>
                {links.data?.data.items.length ? (
                  <QueueRows
                    label="Solicitações de vínculo"
                    wide={wide}
                    columns={['Pessoa', 'Solicitado em']}
                    rows={links.data.data.items.map((row) => ({
                      key: row.id,
                      cells: [row.userName, <AuditInstant key="at" value={row.createdAt} />],
                      name: row.userName,
                      // Resolved here, in the same dialog as Operadores.
                      control: (
                        <Button
                          variant="text"
                          aria-label={`Resolver: ${row.userName}`}
                          onClick={() => setResolving(row)}
                        >
                          Resolver
                        </Button>
                      ),
                      detail: (
                        <>
                          Solicitado em <AuditInstant value={row.createdAt} />
                        </>
                      ),
                    }))}
                  />
                ) : null}
                {links.data?.data.items.length === 0 ? <p>Nenhuma solicitação pendente.</p> : null}
                {links.data ? (
                  <Pagination
                    listName="solicitações de vínculo"
                    updating={links.isFetching}
                    onPageChange={setLinkPage}
                    onNavigated={() => linksHeading.current?.focus()}
                    envelope={pageEnvelope(links.data.data)}
                  />
                ) : null}
              </>
            )}
          </section>
          <section className="flex flex-col gap-stack-sm">
            <h2
              ref={shortageHeading}
              tabIndex={-1}
              className="type-section-title outline-none focus-visible:outline-2"
            >
              Limite de faltas atingido · {alerts.length}
            </h2>
            {alerts.length ? (
              <QueueRows
                label="Limite de faltas atingido"
                wide={wide}
                columns={['Pessoa', 'Faltas', 'Sobras', 'Origens']}
                end={[1, 2]}
                rows={alerts.map((person, index) => {
                  const name = person.operatorName ?? 'Pessoa não identificada';
                  return {
                    key: person.operatorId ?? String(index),
                    cells: [
                      name,
                      signedMoneyOf(person, 'shortage'),
                      signedMoneyOf(person, 'overage'),
                      `${person.sourceCount} ocorrências`,
                    ],
                    name,
                    detail: `Faltas ${signedMoneyOf(person, 'shortage')} · Sobras ${signedMoneyOf(person, 'overage')} · ${person.sourceCount} ocorrências`,
                    control: person.operatorId ? (
                      <Button
                        variant="text"
                        onClick={() => filterPerson(person.operatorId!)}
                        aria-label={`Ver diferenças de ${person.operatorName ?? 'pessoa selecionada'}`}
                      >
                        Ver diferenças da pessoa
                      </Button>
                    ) : undefined,
                  };
                })}
              />
            ) : (
              <p>Ninguém atingiu o limite neste mês.</p>
            )}
            {differences.isError && (
              <Notice
                kind="warning"
                title="Não foi possível ler todas as diferenças pessoais."
                messages={differences.error.errorMessages}
                actions={
                  <Button variant="secondary" onClick={() => void differences.refetch()}>
                    Atualizar diferenças
                  </Button>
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
                <p>{differences.data.data.totalCount} origens</p>
                {differences.data.data.entries.length ? (
                  <QueueRows
                    label="Origens das diferenças pessoais"
                    wide={wide}
                    columns={['Data', 'Diferença']}
                    end={[1]}
                    rows={differences.data.data.entries.map((row) => {
                      const day = formatDate(parseCalendarDate(row.sourceDate.slice(0, 10))!);
                      const amount = formatSignedBrlWire(row.sourceSignedAmount);
                      return {
                        key: `${row.sourceKind}:${row.sourceId}`,
                        cells: [day, amount],
                        href: `${base}/fechamentos/${row.sessionId}`,
                        action: 'Abrir fechamento',
                        name: `${day} · ${amount}`,
                      };
                    })}
                  />
                ) : null}
                <Pagination
                  listName="diferenças pessoais"
                  updating={differences.isFetching}
                  onPageChange={setDifferencePage}
                  onNavigated={() => shortageHeading.current?.focus()}
                  envelope={pageEnvelope(differences.data.data)}
                />
              </>
            )}
            <p>Diferenças não geram desconto automático.</p>
          </section>
          <section className="flex flex-col gap-stack-sm">
            <h2 className="type-section-title">
              Custódia dos caixas · {data.custody.openSessions.length}
            </h2>
            {data.custody.openSessions.length ? (
              <QueueRows
                label="Custódia dos caixas"
                wide={wide}
                columns={['Conta', 'Responsável', 'Início']}
                rows={data.custody.openSessions.map((row) => {
                  const custodian = row.custodianOperatorName ?? 'Responsável indisponível';
                  return {
                    key: row.sessionId,
                    cells: [
                      row.accountName,
                      custodian,
                      row.startedBeforeToday ? 'Turno de dia anterior' : 'Hoje',
                    ],
                    href: `${base}/fechamentos/${row.sessionId}`,
                    action: 'Abrir fechamento',
                    name: `${row.accountName} · ${custodian}${row.startedBeforeToday ? ' · Turno de dia anterior' : ''}`,
                  };
                })}
              />
            ) : (
              <p>Nenhum caixa com turno aberto.</p>
            )}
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

/** The page numbers of an envelope that returns only its page, size and total. */
const pageEnvelope = (data: { page: number; pageSize: number; totalCount: number }) => {
  const totalPages = Math.ceil(data.totalCount / data.pageSize);
  return {
    page: data.page,
    pageSize: data.pageSize,
    totalCount: data.totalCount,
    totalPages,
    hasNext: data.page < totalPages,
    hasPrevious: data.page > 1,
  };
};

/** A grouped row's link is its first line: flush with the lines below and wrapping as text. */
const listLink = 'justify-start px-0 text-start';

interface QueueRow {
  readonly key: string;
  /** One per column, for wide layouts. */
  readonly cells: readonly ReactNode[];
  /** The row's identity: its link's name, and its first line in the grouped list. */
  readonly name: string;
  readonly detail?: ReactNode;
  readonly href?: string;
  readonly action?: string;
  /** In place of a link, for a row that acts on this screen. */
  readonly control?: ReactNode;
}

/** A queue group: a table at `breakpoint.wide`, a grouped list below it. */
function QueueRows({
  label,
  wide,
  columns,
  rows,
  end = [],
}: {
  readonly label: string;
  readonly wide: boolean;
  readonly columns: readonly string[];
  readonly rows: readonly QueueRow[];
  /** Indexes of the figure columns. */
  readonly end?: readonly number[];
}) {
  const link = (row: QueueRow) =>
    row.href ? (
      <ButtonLink
        variant="text"
        data-row-link=""
        className={wide ? undefined : listLink}
        aria-label={`${row.name} · ${row.action}`}
        href={row.href as never}
      >
        {wide ? row.action : `${row.name} · ${row.action}`}
      </ButtonLink>
    ) : null;
  if (!wide)
    return (
      <GroupedList label={label}>
        {rows.map((row) => (
          <GroupedListItem
            key={row.key}
            primary={link(row) ?? row.name}
            secondary={row.detail}
            trailing={row.control}
          />
        ))}
      </GroupedList>
    );
  const actions = rows.some((row) => row.href || row.control);
  return (
    <TableScroll label={`${label}, role horizontalmente`}>
      <Table caption={label}>
        <TableHead>
          <tr>
            {columns.map((column, index) => (
              <Th key={column} align={end.includes(index) ? 'end' : 'start'}>
                {column}
              </Th>
            ))}
            {actions ? <Th action>Abrir</Th> : null}
          </tr>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <Tr key={row.key} href={row.href}>
              {row.cells.map((cell, index) => (
                <Td key={columns[index]} align={end.includes(index) ? 'end' : 'start'}>
                  {cell}
                </Td>
              ))}
              {actions ? <Td action>{link(row) ?? row.control}</Td> : null}
            </Tr>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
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
      <Button variant="secondary" onClick={() => setOpen(!open)}>
        {label} · Conferir responsabilidade
      </Button>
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
