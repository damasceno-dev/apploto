import { expect, it } from 'vitest';
import type {
  ResponseAccountJson,
  ResponseBranchUserJson,
  ResponseOperatorJson,
  ResponseProductJson,
  ResponseTransactionTypeJson,
} from '@loto/api';
import {
  accountTitle,
  clientInput,
  clientPayload,
  durationText,
  durationValue,
  emptyAccount,
  hostsSystemType,
  isSystemCategory,
  linkableMembers,
  memberProtection,
  monthlyRoleAllowed,
  moveTarget,
  pairedAccountId,
  reorderPlan,
  searchClients,
  terminalAccountPayload,
  typeInput,
  typePayload,
} from '@/components/admin/contracts';

const product = (id: string, displayOrder: number): ResponseProductJson => ({
  id,
  name: `Produto ${id}`,
  displayOrder,
  branchId: 'b',
  createdAt: '2026-01-01T00:00:00Z',
  active: true,
});
const member = (id: string, role: ResponseBranchUserJson['role']): ResponseBranchUserJson => ({
  id: `bu-${id}`,
  userId: id,
  name: id,
  email: `${id}@example.invalid`,
  role,
  active: true,
});

it('sends CPF as digits, keeps impossible text and turns blanks into null', () => {
  const typed = {
    ...clientInput(null),
    name: 'Ana',
    phone: '(11) 99999-9999',
    cpf: '529.982.247-25',
    cep: '  ',
  };
  expect(clientPayload(typed)).toEqual({
    name: 'Ana',
    phone: '(11) 99999-9999',
    cpf: '52998224725',
    cep: null,
    address: null,
    phoneSecondary: null,
    email: null,
    notes: null,
  });
});

it('searches the whole list without accents or case', () => {
  const rows = ['José Antônio', 'Maria'].map((name) => ({ ...clientInput(null), id: name, name }));
  const all = rows as unknown as Parameters<typeof searchClients>[0];
  expect(searchClients(all, ' jose ant ').map((row) => row.name)).toEqual(['José Antônio']);
  expect(searchClients(all, '')).toHaveLength(2);
});

it('offers only active members who are not linked to another operator', () => {
  const operators = [
    { id: 'o1', name: 'A', branchId: 'b', userId: 'u1' },
    { id: 'o2', name: 'B', branchId: 'b', userId: null },
  ] as ResponseOperatorJson[];
  const people = [
    member('u1', 'Member'),
    member('u2', 'Member'),
    { ...member('u3', 'Member'), active: false },
  ];
  expect(linkableMembers(people, operators, 'o2').map((row) => row.userId)).toEqual(['u2']);
  expect(linkableMembers(people, operators, 'o1').map((row) => row.userId)).toEqual(['u1', 'u2']);
});

it('sends exactly one conta fiado choice for a new caixa', () => {
  const base = { ...emptyAccount, name: 'Caixa 1' };
  expect(terminalAccountPayload(base)).toEqual({
    name: 'Caixa 1',
    institution: null,
    number: null,
    createTabAccount: true,
  });
  expect(terminalAccountPayload({ ...base, pairing: 'none' })).toMatchObject({
    createTabAccount: false,
  });
  const existing = terminalAccountPayload({
    ...base,
    pairing: 'existing',
    tabAccountId: 't1',
    terminalId: 'm1',
  });
  expect(existing).toMatchObject({ existingTabAccountId: 't1', terminalId: 'm1' });
  expect(existing).not.toHaveProperty('createTabAccount');
});

it('reads the pair from either side and treats a missing field as unpaired', () => {
  const account = (value: Partial<ResponseAccountJson>) =>
    ({ id: 'a', name: 'a', branchId: 'b', ...value }) as ResponseAccountJson;
  expect(pairedAccountId(account({ type: 'Terminal', tabAccountId: 't' }))).toBe('t');
  expect(pairedAccountId(account({ type: 'Tab', terminalAccountId: 'c' }))).toBe('c');
  expect(pairedAccountId(account({ type: 'Terminal' }))).toBeNull();
  expect(pairedAccountId(account({ type: 'Safe' }))).toBeNull();
});

it('swaps distinct neighbours, renumbers ties and refuses a changed product set', () => {
  const rows = [product('a', 10), product('b', 20), product('c', 30)];
  expect(reorderPlan(rows, moveTarget(rows, 'b', -1)!)).toEqual([
    { id: 'b', name: 'Produto b', from: 20, to: 10 },
    { id: 'a', name: 'Produto a', from: 10, to: 20 },
  ]);
  // The half-saved swap is a tie: finishing it still reaches the intended order.
  const half = [product('a', 10), product('b', 10), product('c', 30)];
  const finish = reorderPlan(half, ['b', 'a', 'c'])!;
  const after = half
    .map((row) => ({
      ...row,
      displayOrder: finish.find((s) => s.id === row.id)?.to ?? row.displayOrder,
    }))
    .sort((x, y) => x.displayOrder - y.displayOrder);
  expect(after.map((row) => row.id)).toEqual(['b', 'a', 'c']);
  expect(reorderPlan([...rows, product('d', 40)], ['b', 'a', 'c'])).toBeNull();
  expect(moveTarget(rows, 'a', -1)).toBeNull();
  expect(reorderPlan(rows, ['a', 'b', 'c'])).toEqual([]);
});

it('sends only durations that are exact in hundredths of an hour', () => {
  expect(durationText(7.33)).toEqual({ hours: '7', minutes: '20' });
  expect(durationValue(7.33, { hours: '7', minutes: '20' })).toEqual({ kind: 'unchanged' });
  expect(durationValue(7.33, { hours: '8', minutes: '00' })).toMatchObject({
    kind: 'changed',
    wire: '8.00',
  });
  expect(durationValue(7.33, { hours: '6', minutes: '45' })).toMatchObject({ wire: '6.75' });
  expect(durationValue(7.33, { hours: '7', minutes: '21' })).toMatchObject({ wire: '7.35' });
  expect(durationValue(7.33, { hours: '7', minutes: '25' })).toEqual({ kind: 'imprecise' });
  expect(durationValue(7.33, { hours: '7', minutes: '75' })).toEqual({ kind: 'invalid' });
  expect(durationValue(7.33, { hours: '', minutes: '' })).toEqual({ kind: 'invalid' });
});

it('sends every classification field so none depends on an omission', () => {
  const type = {
    id: 't',
    name: 'PIX',
    categoryId: 'c',
    settlementRule: 'SameDay',
    requiresTabAccountAndClient: false,
    settlementInstrument: 'Pix',
    monthlyFinancialRole: 'None',
    financialClass: 'CaixaAndClientMoney',
  } as ResponseTransactionTypeJson;
  expect(typePayload(typeInput(type))).toEqual({
    name: 'PIX',
    settlementRule: 'SameDay',
    requiresTabAccountAndClient: false,
    fiadoPaymentKind: null,
    settlementInstrument: 'Pix',
    monthlyFinancialRole: 'None',
    financialClass: 'CaixaAndClientMoney',
  });
  expect(monthlyRoleAllowed('BolaoServiceFee', 'Out')).toBe(false);
  expect(monthlyRoleAllowed('CommercialLeftover', 'In')).toBe(false);
  expect(monthlyRoleAllowed('None', undefined)).toBe(true);
});

it('separates categories reserved for the system from those that merely hold a system type', () => {
  const types = [
    { categoryId: 'auto', systemRole: 'FiadoSaleCounterpart' },
    { categoryId: 'receita', systemRole: 'BolaoFee' },
    { categoryId: 'livre', systemRole: null },
  ] as ResponseTransactionTypeJson[];
  expect(isSystemCategory('auto', types)).toBe(true);
  expect(isSystemCategory('receita', types)).toBe(false);
  expect(hostsSystemType('receita', types)).toBe(true);
  expect(hostsSystemType('livre', types)).toBe(false);
});

it('protects the own row, an Admin from a Manager, and the last active Admin', () => {
  const people = [member('admin', 'Admin'), member('gerente', 'Manager'), member('ana', 'Member')];
  expect(memberProtection('Manager', 'gerente', people[1]!, people)).toContain('próprio cargo');
  expect(memberProtection('Manager', 'gerente', people[0]!, people)).toContain(
    'Somente um administrador',
  );
  expect(memberProtection('Manager', 'gerente', people[2]!, people)).toBeNull();
  expect(memberProtection('Admin', 'outra', people[0]!, people)).toContain('única pessoa');
  const two = [...people, member('segunda', 'Admin')];
  expect(memberProtection('Admin', 'segunda', two[0]!, two)).toBeNull();
});

it('adds the type only to account names that repeat', () => {
  const rows = [
    { name: 'Caixa 1', type: 'Terminal' },
    { name: 'Caixa 1', type: 'Tab' },
    { name: 'Cofre', type: 'Safe' },
  ] as const;
  expect(rows.map((row) => accountTitle(row, rows))).toEqual([
    'Caixa 1 (Terminal)',
    'Caixa 1 (Conta fiado)',
    'Cofre',
  ]);
});
