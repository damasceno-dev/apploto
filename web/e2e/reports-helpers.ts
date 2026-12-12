import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import {
  getCardProvider,
  getReceivableTransactionId,
  getSetting,
  getTransactionTransactionId,
  isApiError,
  postSettingLockMonth,
  toIfMatch,
  postCardProvider,
  postBankStatementAccountBinding,
  postCardSettlement,
  postTransaction,
  type ResponseBankReceiptJson,
} from '@loto/api';
import type { OperationalFixture } from './operational-fixtures';

const ymd = (date: string) => date.replaceAll('-', '');

export interface OfxLine {
  date: string;
  amount: string;
  fitId?: string;
  name?: string;
  type?: string;
}

/** A synthetic OFX 1.02 SGML statement (Windows-1252 header, ASCII content, BRL only). */
export function ofx(bankId: string, accountId: string, from: string, to: string, lines: OfxLine[]) {
  const rows = lines
    .map(
      (line) =>
        `<STMTTRN><TRNTYPE>${line.type ?? (line.amount.startsWith('-') ? 'DEBIT' : 'CREDIT')}<DTPOSTED>${ymd(line.date)}<TRNAMT>${line.amount}${line.fitId ? `<FITID>${line.fitId}` : ''}<NAME>${line.name ?? 'SINTETICO'}</STMTTRN>`,
    )
    .join('\n');
  return [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    'SECURITY:NONE',
    'ENCODING:USASCII',
    'CHARSET:1252',
    'COMPRESSION:NONE',
    'OLDFILEUID:NONE',
    'NEWFILEUID:NONE',
    '',
    '<OFX>',
    '<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>' +
      ymd(to) +
      '<LANGUAGE>POR</SONRS></SIGNONMSGSRSV1>',
    '<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STATUS><CODE>0<SEVERITY>INFO</STATUS><STMTRS><CURDEF>BRL',
    `<BANKACCTFROM><BANKID>${bankId}<ACCTID>${accountId}<ACCTTYPE>CHECKING</BANKACCTFROM>`,
    `<BANKTRANLIST><DTSTART>${ymd(from)}<DTEND>${ymd(to)}`,
    rows,
    '</BANKTRANLIST><LEDGERBAL><BALAMT>0.00<DTASOF>' + ymd(to) + '</LEDGERBAL>',
    '</STMTRS></STMTTRNRS></BANKMSGSRSV1>',
    '</OFX>',
    '',
  ].join('\n');
}

/** A real card claim settled through a provider batch with explicit fee zero: one pending receipt. */
export async function cardReceipt(
  f: OperationalFixture,
  gross: number,
  label: string,
  options: {
    fee?: number | null;
    on?: string;
    claimOn?: string;
    claimId?: string;
    claimValue?: number;
    observedNet?: number;
  } = {},
): Promise<ResponseBankReceiptJson> {
  const fee = options.fee === undefined ? 0 : options.fee;
  const claim = options.claimId
    ? { id: options.claimId }
    : (
        await postTransaction(
          {
            date: options.claimOn ?? f.today,
            value: options.claimValue ?? gross,
            accountId: f.cashboxes[0]!.id,
            transactionTypeId: f.cardType.id,
          },
          { 'Idempotency-Key': randomUUID() },
          { client: f.operator.client },
        )
      ).data;
  let provider = (await getCardProvider({ client: f.verifier.client })).data.find(
    (row) => row.externalIdentity === `provedor-${f.branch.branchId}`,
  );
  if (!provider)
    provider = (
      await postCardProvider(
        {
          name: 'Provedor relatórios',
          externalIdentity: `provedor-${f.branch.branchId}`,
          bankAccountId: f.bank.id,
          brand: 'Marca sintética',
          delayDays: 0,
          businessDays: false,
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.verifier.client },
      )
    ).data;
  const current = (await getTransactionTransactionId(claim.id, { client: f.verifier.client })).data;
  const receivable = (
    await getReceivableTransactionId(claim.id, undefined, { client: f.verifier.client })
  ).data;
  const batch = (
    await postCardSettlement(
      {
        providerId: provider.id,
        providerVersion: provider.version,
        externalIdentity: `lote-${label}-${randomUUID().slice(0, 8)}`,
        occurredOn: options.on ?? f.today,
        planningBasisOn: options.on ?? f.today,
        ...(fee === null
          ? { confirmedFee: null, managerConfirmedFee: false }
          : {
              confirmedFee: fee,
              managerConfirmedFee: true,
              feeBasis: 'Extrato sintético',
              feeEvidence: `Taxa ${fee} confirmada`,
            }),
        ...(options.observedNet === undefined ? {} : { observedNetAmount: options.observedNet }),
        items: [
          {
            transactionId: claim.id,
            transactionVersion: current.version,
            expectedVersion: receivable.version,
            grossAmount: gross,
          },
        ],
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    )
  ).data;
  return batch.bankReceipt;
}

export async function uploadStatement(page: Page, name: string, content: string | Buffer) {
  await page.getByLabel('Arquivo OFX').setInputFiles({
    name,
    mimeType: 'application/x-ofx',
    buffer: typeof content === 'string' ? Buffer.from(content, 'latin1') : content,
  });
}

/** No request to the named API path family was sent while `run` executed. */
export async function noReadsOf(page: Page, fragment: string, run: () => Promise<void>) {
  let reads = 0;
  const listener = (request: { url(): string }) => {
    if (request.url().includes(fragment)) reads++;
  };
  page.on('request', listener);
  try {
    await run();
  } finally {
    page.off('request', listener);
  }
  expect(reads).toBe(0);
}

/** Binds the fixture bank account to a synthetic BANKID/ACCTID through the real API. */
export async function bindStatement(
  f: OperationalFixture,
  bankId = '999',
  accountId = `SINT${f.branch.branchId.slice(0, 6)}`,
) {
  return (
    await postBankStatementAccountBinding(
      { bankAccountId: f.bank.id, bankIdentity: bankId, accountIdentity: accountId },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    )
  ).data;
}

/** Imports a statement through the real page and returns the import id from the address. */
export async function importThroughPage(page: Page, name: string, content: string | Buffer) {
  await uploadStatement(page, name, content);
  await page.getByRole('button', { name: 'Importar extrato', exact: true }).click();
  await expect(page).toHaveURL(/extrato=[0-9a-f-]{36}/);
  return new URL(page.url()).searchParams.get('extrato')!;
}

/** Locks every month through year/month with the verifier, one earlier month first when the API names one. */
export async function lockThrough(f: OperationalFixture, year: number, month: number) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const setting = (await getSetting({ client: f.verifier.client })).data;
    if (setting.lockDate.slice(0, 7) >= `${year}-${String(month).padStart(2, '0')}`) return;
    const result = await postSettingLockMonth(
      { year, month },
      { 'If-Match': toIfMatch(setting.version) },
      { client: f.verifier.client },
    ).catch((error: unknown) => error);
    if (!isApiError(result)) return;
    const named = /\b(\d{2})\/(\d{4})\b/.exec(result.errorMessages.join(' '));
    if (!named) throw new Error(`Lock refused: ${result.errorMessages.join(' ')}`);
    const earlier = await getSetting({ client: f.verifier.client });
    await postSettingLockMonth(
      { year: Number(named[2]), month: Number(named[1]) },
      { 'If-Match': toIfMatch(earlier.data.version) },
      { client: f.verifier.client },
    );
  }
  throw new Error('Month lock did not converge.');
}
