// The day a lotérica moves from Access and the days after it, on the SYNTHETIC export written by
// server/tools/access_import/synthetic.py: grouped mapping in the browser, the first shift from the
// last imported count, an old debt paid, an imported cheque deposited/returned/converted, the first
// close approved, the first month locked and reports equal to the imported opening; then a shop
// opened by hand, and the failure cases of the day itself.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  getClientClientIdFiadoStatement,
  getGoLiveImports,
  getGoLiveImportsId,
  getGoLiveOpenings,
  getReportChequesOpenAging,
  getReportFiadoBalance,
  getSession,
  getSessionOpeningProposal,
  getSessionSessionIdReview,
  getSetting,
  postAccountBank,
  postChequeDeposit,
  postChequeTransactionIdConvertToFiado,
  postChequeTransactionIdReturn,
  postClient,
  postGoLiveImports,
  postGoLiveImportsIdActivate,
  postGoLiveImportsIdMapping,
  postGoLiveImportsIdPreview,
  postSettingLockMonth,
  type RequestGoLiveResolutionJson,
  toIfMatch,
} from '@loto/api';
import { operationalFixture, productLogin } from './operational-fixtures';
import { approveFixture, branchClock } from './operational-proof-helpers';
import { readState, repoRoot } from './stack';

const cents = (value: string) => Math.round(Number(value) * 100);
const brl = (centValue: number) => {
  const abs = Math.abs(centValue);
  return `${centValue < 0 ? '-' : ''}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
};

const started = Date.now();
let last = started;
/** Guide step timings for first-shop.md (seconds since the previous step and since the start). */
const lap = (step: string) => {
  const now = Date.now();
  console.log(
    `[guia] ${step}: ${Math.round((now - last) / 1000)} s (total ${Math.round((now - started) / 1000)} s)`,
  );
  last = now;
};

async function openRow(page: Page, table: string, id: string) {
  await page.getByLabel('Filtrar tabela ou pendência').fill(table);
  const row = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: new RegExp(`\\(${table} ${id}\\)$`) }) });
  if (!(await row.evaluate((el) => (el as HTMLDetailsElement).open)))
    await row.locator('summary').click();
  return row;
}

/** A new synthetic export (never customer data), parsed back for the expected figures. */
async function syntheticExport() {
  const root = await mkdtemp(path.join(tmpdir(), 'loto-golive-synthetic-'));
  const tables = path.join(root, 'tables');
  execFileSync('python3', [path.join(repoRoot, 'server/tools/access_import/synthetic.py'), tables]);
  const files = await Promise.all(
    (await readdir(tables)).map(async (name) => ({
      name,
      mimeType: 'text/csv',
      buffer: await readFile(path.join(tables, name)),
    })),
  );
  const table = (name: string) => {
    const [header, ...lines] = files
      .find((f) => f.name === `${name}.csv`)!
      .buffer.toString('utf8')
      .split('\r\n')
      .filter(Boolean);
    const columns = header!.split(',');
    return lines.map((line) => Object.fromEntries(line.split(',').map((v, i) => [columns[i]!, v])));
  };
  return { root, tables, files, table };
}

async function decideGroup(
  page: Page,
  label: string,
  fill: (form: import('@playwright/test').Locator) => Promise<void>,
) {
  await page.getByLabel('Filtrar grupos').fill(label);
  await page
    .getByRole('listitem')
    .filter({ hasText: label })
    .getByRole('button', { name: 'Decidir este grupo' })
    .click();
  const form = page.locator('fieldset').filter({ has: page.getByText(/^Decisão para /) });
  await fill(form);
  await form
    .getByRole('checkbox', { name: 'Conferi o grupo, o período e a quantidade de registros.' })
    .check();
  await form.getByRole('button', { name: /^Aplicar a \d+ registros$/ }).click();
}

test.describe.serial('go-live first week', () => {
  test.afterAll(async () => branchClock(null));

  test('[GL1] imported shop: grouped mapping, then the first week from the last imported count', async ({
    page,
  }) => {
    test.setTimeout(600_000);
    await branchClock('2026-11-16', '09:00');
    const f = await operationalFixture('GL1', 2);
    const source = await syntheticExport();
    try {
      const clients: Record<string, string> = {};
      for (const row of source.table('TblClientes'))
        clients[row.cli_id!] = (
          await postClient(
            { name: `Cliente sintético GL1 ${row.cli_id}`, phone: '11988887777' },
            { client: f.owner.client },
          )
        ).data.id;
      const bank = (await postAccountBank({ name: 'Banco GL1' }, { client: f.owner.client })).data;

      await test.step('browser: upload the export', async () => {
        await productLogin(page, f, f.manager, '/gestao/implantacao');
        await page.getByLabel('Versão da exportação').selectOption('mestre-1.5.0');
        await page.getByLabel('Codificação', { exact: true }).selectOption('utf-8-sig');
        await page.getByLabel('Tabelas CSV').setInputFiles(source.files);
        await page.getByRole('button', { name: 'Enviar para revisão' }).click();
        await expect(
          page.getByRole('heading', { name: 'Revisar mapeamento e resolução' }),
        ).toBeVisible();
      });
      lap('1 enviar a exportação');
      const importId = (await getGoLiveImports({ client: f.owner.client })).data[0]!.id;
      let imported = (await getGoLiveImportsId(importId, { client: f.owner.client })).data;
      await test.step('browser: server suggestions, then the catalog rows one by one (guide steps 2-3)', async () => {
        await page.getByRole('button', { name: /^Aplicar \d+ sugestões ao rascunho$/ }).click();
        lap('3 aplicar sugestões');
        const contas = imported.tables.TblContas ?? [];
        const terminals = contas.filter((x) => x.con_tipo === 'Terminal');
        for (const [index, conta] of terminals.entries()) {
          const row = await openRow(page, 'TblContas', conta.con_id!);
          await row.getByLabel('Destino do registro').selectOption('Map');
          await row
            .getByLabel('Motivo e evidência')
            .fill('Caixa da filial para este terminal do Access');
          await row.getByLabel('Conta de destino').selectOption(f.cashboxes[index]!.id);
          await row.getByLabel('Terminal físico').selectOption(f.cashboxes[index]!.terminalId!);
        }
        for (const conta of contas.filter((x) => x.con_tipo === 'Fiado')) {
          const terminal = imported.suggestions.find(
            (x) => x.table === 'TblContas' && x.sourceId === conta.con_id,
          )!.sourceTerminalId!;
          const row = await openRow(page, 'TblContas', conta.con_id!);
          await expect(row.getByLabel('Terminal de origem associado ao fiado')).toHaveValue(
            terminal,
          );
          await row
            .getByLabel('Conta de destino')
            .selectOption(
              f.cashboxes[terminals.findIndex((x) => x.con_id === terminal)]!.tabAccountId!,
            );
        }
        for (const conta of contas.filter((x) => x.con_tipo === 'Conta Corrente')) {
          const row = await openRow(page, 'TblContas', conta.con_id!);
          await row.getByLabel('Destino do registro').selectOption('Exclude');
          await row.getByLabel('Tratamento da exclusão').selectOption('KnownIrrelevant');
          await row
            .getByLabel('Motivo e evidência')
            .fill('Conta bancária sem movimento no recorte');
        }
        for (const [id, clientId] of Object.entries(clients)) {
          const row = await openRow(page, 'TblClientes', id);
          await row.getByLabel('Destino do registro').selectOption('Map');
          await row.getByLabel('Motivo e evidência').fill('Cliente da filial');
          await row.getByLabel('Cliente identificado').selectOption(clientId);
        }
        const lock = await openRow(page, 'TblConfiguracao', '1');
        await lock.getByLabel('Destino do registro').selectOption('LockBoundary');
        await lock.getByLabel('Motivo e evidência').fill('Fechamento do último dia no Access');
        await lock.getByLabel('Data de origem comprovada / bloqueio').fill('14/11/2026');
        await lock.getByRole('checkbox', { name: /Confirmei a integridade do histórico/ }).check();
        await page.getByLabel('Filtrar tabela ou pendência').fill('');
        lap('2 associar cadastros');
      });
      await test.step('browser: suggestions, a few group decisions and the rest as evidence', async () => {
        // Cashbox 1: three consecutive days; cashbox 2: two days with a gap, decided in two passes.
        for (const [box, from, to] of [
          ['Caixa Sintético 1', '12/11/2026', '14/11/2026'],
          ['Caixa Sintético 2', '14/11/2026', '14/11/2026'],
          ['Caixa Sintético 2', '10/11/2026', '10/11/2026'],
        ] as const)
          await decideGroup(page, `Terminal ${box} · contagem, relatório e taxas`, async (form) => {
            await form.getByLabel('Destino do grupo').selectOption('CountedSession');
            await form
              .getByLabel('Motivo e evidência do grupo')
              .fill('Último dia contado; a lotérica confirmou quem estava no caixa');
            await form
              .getByLabel('Quem estava com o caixa (custódia comprovada)')
              .selectOption(f.operator.operatorId!);
            await form.getByLabel('Hora de início do turno (horário da filial)').fill('08:00');
            await form.getByLabel('Hora de fim do turno (horário da filial)').fill('17:00');
            await form
              .getByRole('checkbox', { name: /Confirmo a integridade do histórico/ })
              .check();
            await form.getByLabel('A partir de').fill(from);
            await form.getByLabel('Até').fill(to);
          });
        for (const [label, action] of [
          [
            'Fiado Caixa Sintético 1_Fiado · tipo 2 Cliente · Negativo · sem pagamento',
            'ImportedDebt',
          ],
          [
            'Fiado Caixa Sintético 2_Fiado · tipo 2 Cliente · Negativo · sem pagamento',
            'ImportedDebt',
          ],
          [
            'Fiado Caixa Sintético 1_Fiado · tipo 23 Cliente · Positivo · sem pagamento',
            'Transaction',
          ],
          [
            'Fiado Caixa Sintético 2_Fiado · tipo 23 Cliente · Positivo · sem pagamento',
            'Transaction',
          ],
        ] as const)
          await decideGroup(page, label, async (form) => {
            await form.getByLabel('Destino do grupo').selectOption(action);
            await form
              .getByLabel('Motivo e evidência do grupo')
              .fill('Fiado do Access: vendas e pagamentos do cliente');
            await form.getByLabel('Quem registrou (operador)').selectOption(f.operator.operatorId!);
            await form
              .getByRole('checkbox', { name: /Confirmo a integridade do histórico/ })
              .check();
          });
        for (const box of ['Caixa Sintético 1', 'Caixa Sintético 2'])
          await decideGroup(
            page,
            `Terminal ${box} · tipo 15 Depósito Cheque · Negativo · sem pagamento`,
            async (form) => {
              await form.getByLabel('Destino do grupo').selectOption('OpeningCheque');
              await form
                .getByLabel('Motivo e evidência do grupo')
                .fill('Cheque sem pagamento no Access e em mãos na implantação');
              await form.getByLabel('Conta de destino (opcional)').selectOption(f.safe.id);
              await form
                .getByLabel('Quem registrou (operador)')
                .selectOption(f.operator.operatorId!);
            },
          );
        lap('4 decidir grupos');
        await page.getByText(/^Encerrar o restante sem decisão/).click();
        await page
          .getByLabel('Motivo do restante')
          .fill('Movimento anterior sem custódia comprovada: fica como evidência');
        await page
          .getByRole('checkbox', { name: /^Conferi que estes \d+ registros ficam fora/ })
          .check();
        await page.getByRole('button', { name: /^Encerrar \d+ registros como evidência$/ }).click();
        lap('5 encerrar o restante');
        await page.getByRole('button', { name: 'Salvar mapeamento' }).click();
        await expect(page.getByText(/^Revisão 1 · /)).toBeVisible();
        await page.getByRole('button', { name: 'Gerar prévia' }).click();
        await expect(page.getByText('Nada bloqueia a ativação desta prévia.')).toBeVisible({
          timeout: 60_000,
        });
        lap('6 salvar e gerar prévia');
        await page
          .getByRole('checkbox', {
            name: 'Revisei esta versão, os destinos, as exclusões e as evidências.',
          })
          .check();
        await page.getByRole('button', { name: 'Confirmar ativação desta versão' }).click();
        await expect(page.getByText('Ativação confirmada')).toBeVisible({ timeout: 60_000 });
        lap('8 confirmar ativação');
      });
      imported = (await getGoLiveImportsId(importId, { client: f.owner.client })).data;
      expect(imported.status).toBe('Activated');
      for (const [index, days] of [
        [0, ['2026-11-12', '2026-11-13', '2026-11-14']],
        [1, ['2026-11-10', '2026-11-14']],
      ] as const) {
        const sessions = (
          await getSession(
            { AccountId: f.cashboxes[index]!.id, DateFrom: '2026-11-01', DateTo: '2026-11-15' },
            { client: f.verifier.client },
          )
        ).data.items;
        expect(
          [...sessions]
            .sort((a, b) => (a.custody.sequence ?? 0) - (b.custody.sequence ?? 0))
            .map((x) => [x.custody.sequence, x.date.slice(0, 10)]),
        ).toEqual(days.map((day, i) => [i + 1, day]));
      }

      // Expected figures straight from the synthetic CSV.
      const ledger = source.table('TblLancamentos');
      const stock = source.table('TblEstoque');
      const fiadoNet = new Map<string, number>();
      for (const row of ledger.filter((x) => ['11', '12'].includes(x.id_conta!)))
        fiadoNet.set(
          row.id_cliente!,
          (fiadoNet.get(row.id_cliente!) ?? 0) +
            (row.lco_sinal === 'Negativo' ? 1 : -1) * cents(row.lco_valor!),
        );
      const lastCount = stock.filter(
        (x) =>
          x.con_id === '6' &&
          x.est_data!.startsWith('2026/11/14') &&
          ['2', '3', '4', '6', '11'].includes(x.prod_id!),
      );
      const lastCash = cents(lastCount.find((x) => x.prod_id === '6')!.est_valor!);
      const chequeRows = ledger.filter((x) => x.id_tipo === '15' && !x.lco_data_pagamento);

      let sessionId = '';
      await test.step('browser: the first shift opens from the last imported count', async () => {
        const proposal = (
          await getSessionOpeningProposal(
            { accountId: f.cashboxes[0]!.id },
            { client: f.operator.client },
          )
        ).data;
        expect(proposal.sourceKind).toBe('PreviousSession');
        expect(
          imported.targets.some(
            (t) => t.targetId === proposal.sourceId && t.targetKind === 'CountedSession',
          ),
        ).toBe(true);
        expect(proposal.items.reduce((sum, x) => sum + Math.round((x.value ?? 0) * 100), 0)).toBe(
          lastCount.reduce((sum, x) => sum + cents(x.est_valor!), 0),
        );
        await productLogin(page, f, f.operator, `/fechamentos/abrir?conta=${f.cashboxes[0]!.id}`);
        await page
          .getByRole('button', { name: 'Conferir abertura e iniciar', exact: true })
          .click();
        await expect(page).toHaveURL(/\/fechamentos\/[0-9a-f-]{36}$/);
        sessionId = page.url().split('/').at(-1)!;
      });

      const debtor = [...fiadoNet.entries()].find(([, value]) => value > 1000)![0];
      await test.step('browser: a client pays an old debt in cash', async () => {
        const method = f.types.find((row) => row.fiadoPaymentKind === 'CountedCash')!;
        await page.goto(`${f.base}/clientes/${clients[debtor]}/receber`);
        await page
          .getByLabel('Conta de fiado', { exact: true })
          .selectOption(f.cashboxes[0]!.tabAccountId!);
        await page.getByLabel('Como o cliente pagou?', { exact: true }).selectOption(method.id);
        await page.getByLabel('Valor', { exact: true }).fill('10,00');
        await page.getByRole('button', { name: 'Confirmar recebimento', exact: true }).click();
        await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
        const statement = (
          await getClientClientIdFiadoStatement(clients[debtor]!, {}, { client: f.verifier.client })
        ).data;
        expect(Math.round(statement.closingBalance * 100)).toBe(fiadoNet.get(debtor)! - 1000);
      });

      let convertedCents = 0;
      await test.step('api: an imported cheque is deposited, returned and converted', async () => {
        const openings = (await getGoLiveOpenings({ client: f.owner.client })).data.filter(
          (x) => x.sourceImportId === importId,
        );
        expect(
          openings.filter((x) => x.isCheque).reduce((n, x) => n + x.transactionIds.length, 0),
        ).toBe(chequeRows.length);
        const single = openings.find((x) => x.isCheque && x.transactionIds.length === 1)!;
        const cheque = single.transactionIds[0]!;
        const deposit = (
          await postChequeDeposit(
            {
              bankAccountId: bank.id,
              occurredOn: '2026-11-16',
              items: [{ transactionId: cheque, expectedVersion: 0 }],
            },
            { 'Idempotency-Key': randomUUID() },
            { client: f.owner.client },
          )
        ).data;
        const depositEvent = deposit.receivables[0]!.currentDepositEventId!;
        await postChequeTransactionIdReturn(
          cheque,
          {
            depositEventId: depositEvent,
            expectedVersion: 1,
            occurredOn: '2026-11-16',
            clientId: clients['1']!,
            nextExpectedDepositDate: '2026-11-30',
            returnReason: 'Devolvido (sintético)',
          },
          { 'Idempotency-Key': randomUUID() },
          { client: f.owner.client },
        );
        const converted = (
          await postChequeTransactionIdConvertToFiado(
            cheque,
            {
              expectedVersion: 2,
              clientId: clients['1']!,
              tabAccountId: f.cashboxes[0]!.tabAccountId!,
              occurredOn: '2026-11-16',
            },
            { 'Idempotency-Key': randomUUID() },
            { client: f.owner.client },
          )
        ).data;
        expect(converted.receivables[0]!.status).not.toBe('Open');
        convertedCents = cents(chequeRows.find((x) => !x.id_cliente)!.lco_valor!);
      });

      await test.step('browser + api: the first close is counted and approved', async () => {
        const review = (await getSessionSessionIdReview(sessionId, { client: f.verifier.client }))
          .data;
        await page.goto(`${f.base}/fechamentos/${sessionId}`);
        for (const row of review.items.filter((x) => !x.isCashVarianceProduct)) {
          const opening = Math.round((row.openingValue ?? 0) * 100);
          await page
            .getByLabel(`Fechamento · ${row.productName}`, { exact: true })
            .fill(brl(row.productName === 'Dinheiro' ? opening + 1000 : opening));
        }
        await page.getByRole('button', { name: 'Conferir', exact: true }).click();
        await expect(page.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
        await page.getByRole('button', { name: 'Enviar para aprovação', exact: true }).click();
        await expect
          .poll(
            async () =>
              (await getSessionSessionIdReview(sessionId, { client: f.verifier.client })).data
                .status,
          )
          .toBe('Submitted');
        expect(lastCash).toBeGreaterThan(0);
        await approveFixture(f, sessionId);
        const approved = (await getSessionSessionIdReview(sessionId, { client: f.verifier.client }))
          .data;
        expect(approved.status).toBe('Approved');
        expect(approved.items.find((x) => x.isCashVarianceProduct)?.closingValue ?? 0).toBe(0);
      });

      await test.step('api: the first month locks and the reports equal the imported opening', async () => {
        await branchClock('2026-12-01', '09:00');
        const setting = (await getSetting({ client: f.owner.client })).data;
        await postSettingLockMonth(
          { year: 2026, month: 11 },
          { 'If-Match': toIfMatch(setting.version) },
          { client: f.owner.client },
        );
        expect((await getSetting({ client: f.owner.client })).data.lockDate.slice(0, 10)).toBe(
          '2026-11-30',
        );
        const balance = (await getReportFiadoBalance({}, { client: f.owner.client })).data;
        const expected = [...fiadoNet.values()].reduce((a, b) => a + b, 0) - 1000 + convertedCents;
        expect(Math.round(balance.totalOutstanding * 100)).toBe(expected);
        const aging = (
          await getReportChequesOpenAging({ Page: 1, PageSize: 50 }, { client: f.owner.client })
        ).data;
        expect(aging.openRowCount).toBe(chequeRows.length - 1);
      });
    } finally {
      await rm(source.root, { recursive: true, force: true });
    }
  });

  test('[GL2] shop opened by hand: physical opening count, then the first shift from it', async ({
    page,
  }) => {
    await branchClock('2026-11-16', '09:00');
    const f = await operationalFixture('GL2');
    const cash = f.products.find((x) => x.name === 'Dinheiro')!;
    await productLogin(page, f, f.manager, '/gestao/implantacao');
    await page.getByLabel('Caixa da contagem inicial').selectOption(f.cashboxes[0]!.id);
    await page.getByRole('button', { name: 'Consultar contagem atual' }).click();
    await page.getByRole('button', { name: 'Adicionar produto contado' }).click();
    await page.getByLabel('Produto contado 1').selectOption(cash.id);
    await page.getByLabel('Valor contado 1').fill('350,00');
    await page
      .getByRole('checkbox', { name: 'Conferi todos os produtos e valores desta contagem.' })
      .check();
    await page.getByRole('button', { name: 'Registrar contagem inicial' }).click();
    await expect
      .poll(
        async () =>
          (
            await getSessionOpeningProposal(
              { accountId: f.cashboxes[0]!.id },
              { client: f.operator.client },
            )
          ).data.sourceKind,
      )
      .toBe('OpeningCount');
    await productLogin(page, f, f.operator, `/fechamentos/abrir?conta=${f.cashboxes[0]!.id}`);
    await page.getByRole('button', { name: 'Conferir abertura e iniciar', exact: true }).click();
    await expect(page).toHaveURL(/\/fechamentos\/[0-9a-f-]{36}$/);
    const review = (
      await getSessionSessionIdReview(page.url().split('/').at(-1)!, { client: f.verifier.client })
    ).data;
    expect(review.items.find((x) => x.productId === cash.id)?.openingValue).toBe(350);
  });

  test('[GL3] the day itself: a cut file, two confirmations at once, a file changed after the preview and a restored backup', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await branchClock('2026-11-16', '09:00');
    const f = await operationalFixture('GL3', 2);
    const source = await syntheticExport();
    try {
      await test.step('browser: a file cut in the middle is refused by name and line', async () => {
        const ledger = source.files.find((x) => x.name === 'TblLancamentos.csv')!;
        const text = ledger.buffer.toString('utf8');
        const cut = {
          ...ledger,
          buffer: Buffer.from(
            text.slice(0, text.lastIndexOf(',', Math.floor(text.length / 2))),
            'utf8',
          ),
        };
        await productLogin(page, f, f.manager, '/gestao/implantacao');
        await page.getByLabel('Versão da exportação').selectOption('mestre-1.5.0');
        await page.getByLabel('Codificação', { exact: true }).selectOption('utf-8-sig');
        await page
          .getByLabel('Tabelas CSV')
          .setInputFiles(source.files.map((x) => (x === ledger ? cut : x)));
        await page.getByRole('button', { name: 'Enviar para revisão' }).click();
        await expect(page.getByText(/^Arquivo TblLancamentos\.csv, linha \d+: /)).toBeVisible();
        expect((await getGoLiveImports({ client: f.owner.client })).data).toHaveLength(0);
      });
      const upload = async (files: typeof source.files) =>
        (
          await postGoLiveImports(
            {
              profile: 'mestre-1.5.0',
              encoding: 'utf-8-sig',
              files: files.map((x) => ({ name: x.name, base64: x.buffer.toString('base64') })),
            },
            { 'Idempotency-Key': randomUUID() },
            { client: f.owner.client },
          )
        ).data;
      const first = await upload(source.files);
      const client = (
        await postClient(
          { name: 'Cliente sintético GL3', phone: '11988887777' },
          { client: f.owner.client },
        )
      ).data.id;
      const debt = first.tables.TblLancamentos!.find(
        (x) => x.id_conta === '11' && x.id_tipo === '2',
      )!;
      const minimal: RequestGoLiveResolutionJson[] = [
        {
          table: 'TblContas',
          sourceId: '11',
          action: 'Map',
          accountId: f.cashboxes[0]!.tabAccountId,
          sourceTerminalId: '6',
          reason: 'Fiado do caixa 1',
        },
        {
          table: 'TblClientes',
          sourceId: debt.id_cliente!,
          action: 'Map',
          clientId: client,
          reason: 'Cliente',
        },
        {
          table: 'TblLancamentos',
          sourceId: debt.lco_id!,
          action: 'ImportedDebt',
          operatorId: f.operator.operatorId,
          transactionTypeId: f.fiadoType.id,
          historyComplete: true,
          reason: 'Uma dívida sintética',
        },
        ...[
          'TblLancamentos',
          'TblEstoque',
          'TblRegistroPonto',
          'TblMovimentacaoBancoHoras',
          'TblRelMensal',
          'TblLoteriaEspecial',
        ].flatMap((table) =>
          (first.tables[table] ?? [])
            .filter((row) => !(table === 'TblLancamentos' && row.lco_id === debt.lco_id))
            .map((row) => ({
              table,
              sourceId: Object.values(row)[0]!,
              action: 'Exclude',
              exclusionDisposition: 'OutsideScope',
              reason: 'Fora do recorte da prova',
            })),
        ),
        {
          table: 'TblConfiguracao',
          sourceId: '1',
          action: 'LockBoundary',
          sourceDate: `${first.tables.TblConfiguracao![0]!.conf_dtfechamento!.slice(0, 10).replaceAll('/', '-')}T00:00:00`,
          historyComplete: true,
          reason: 'Bloqueio do Access',
        },
      ];
      await postGoLiveImportsIdMapping(
        first.id,
        { expectedRevision: 0, resolutions: minimal },
        { 'Idempotency-Key': randomUUID() },
        { client: f.owner.client },
      );
      const preview = (
        await postGoLiveImportsIdPreview(
          first.id,
          { expectedRevision: 1, resolutions: [] },
          { 'Idempotency-Key': randomUUID() },
          { client: f.owner.client },
        )
      ).data;
      expect(preview.preview!.canActivate).toBe(true);
      const confirm = {
        dryRunVersion: preview.preview!.toolVersion,
        mappingRevision: 1,
        previewId: preview.previewId!,
        sourceDigest: preview.sourceDigest,
        targetFingerprint: preview.targetFingerprint!,
      };

      await test.step('api: a file changed after the preview is a new source; the old confirmation names the old digest', async () => {
        const changed = source.files.map((x) =>
          x.name === 'TblLancamentos.csv'
            ? {
                ...x,
                buffer: Buffer.from(
                  x.buffer
                    .toString('utf8')
                    .replace('Venda fiado sintética', 'Venda fiado alterada'),
                  'utf8',
                ),
              }
            : x,
        );
        const second = await upload(changed);
        expect(second.id).not.toBe(first.id);
        expect(second.sourceDigest).not.toBe(first.sourceDigest);
        const wrong = await postGoLiveImportsIdActivate(
          first.id,
          { ...confirm, sourceDigest: second.sourceDigest },
          { 'Idempotency-Key': randomUUID() },
          { client: f.owner.client },
        ).then(
          () => 200,
          (error: { status?: number }) => error.status ?? 0,
        );
        expect(wrong).toBe(409);
      });

      const state = await readState();
      const db = state.owned.containers.find((name) => name.startsWith('loto-web-m2-e2e-db-'))!;
      const dump = path.join(source.root, 'antes-da-ativacao.dump');
      await test.step('ops: a backup taken just before the activation', async () => {
        const bytes = execFileSync(
          'docker',
          ['exec', db, 'pg_dump', '-U', 'postgres', '-Fc', 'loto_dev_web_m2_e2e'],
          { maxBuffer: 512 * 1024 * 1024 },
        );
        await writeFile(dump, bytes, { mode: 0o600 });
      });

      await test.step('api: two people confirm at once; one cutover happens', async () => {
        const results = await Promise.allSettled([
          postGoLiveImportsIdActivate(
            first.id,
            confirm,
            { 'Idempotency-Key': randomUUID() },
            { client: f.owner.client },
          ),
          postGoLiveImportsIdActivate(
            first.id,
            confirm,
            { 'Idempotency-Key': randomUUID() },
            { client: f.manager.client },
          ),
        ]);
        expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
        const statement = (
          await getClientClientIdFiadoStatement(client, {}, { client: f.verifier.client })
        ).data;
        expect(statement.closingBalance).toBe(Number(debt.lco_valor));
        expect(statement.items).toHaveLength(1);
      });

      await test.step('ops: restoring the backup returns the branch to the reviewed preview; confirming again works once', async () => {
        execFileSync(
          'docker',
          [
            'exec',
            '-i',
            db,
            'pg_restore',
            '-U',
            'postgres',
            '-d',
            'loto_dev_web_m2_e2e',
            '--clean',
            '--if-exists',
            '--single-transaction',
          ],
          {
            input: await readFile(dump),
            maxBuffer: 64 * 1024 * 1024,
          },
        );
        const restored = (await getGoLiveImportsId(first.id, { client: f.owner.client })).data;
        expect(restored.status).toBe('ReviewedPreview');
        expect(
          (await getClientClientIdFiadoStatement(client, {}, { client: f.verifier.client })).data
            .closingBalance,
        ).toBe(0);
        // A restore rewrites every row (new PostgreSQL xmin): the old confirmation no longer names
        // the branch state, so it is refused, and a fresh preview is confirmed exactly once.
        const stale = await postGoLiveImportsIdActivate(
          first.id,
          confirm,
          { 'Idempotency-Key': randomUUID() },
          { client: f.owner.client },
        ).then(
          () => 200,
          (error: { status?: number }) => error.status ?? 0,
        );
        expect(stale).toBe(409);
        const fresh = (
          await postGoLiveImportsIdPreview(
            first.id,
            { expectedRevision: 1, resolutions: [] },
            { 'Idempotency-Key': randomUUID() },
            { client: f.owner.client },
          )
        ).data;
        expect(fresh.preview!.canActivate).toBe(true);
        const again = (
          await postGoLiveImportsIdActivate(
            first.id,
            {
              ...confirm,
              previewId: fresh.previewId!,
              targetFingerprint: fresh.targetFingerprint!,
            },
            { 'Idempotency-Key': randomUUID() },
            { client: f.owner.client },
          )
        ).data;
        expect(again.status).toBe('Activated');
        expect(
          (await getClientClientIdFiadoStatement(client, {}, { client: f.verifier.client })).data
            .closingBalance,
        ).toBe(Number(debt.lco_valor));
      });
    } finally {
      await rm(source.root, { recursive: true, force: true });
    }
  });
});
