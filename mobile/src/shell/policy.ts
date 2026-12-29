import type { Role } from '@loto/api';

export type DestinationKey =
  | 'queue'
  | 'approval'
  | 'past-shift-new'
  | 'past-shift-move'
  | 'today'
  | 'open'
  | 'close'
  | 'correction'
  | 'transactions'
  | 'create'
  | 'plan-new'
  | 'plan'
  | 'edit'
  | 'safe-deposit'
  | 'clients'
  | 'statement'
  | 'payment'
  | 'dashboard'
  | 'ledger'
  | 'fiado'
  | 'aging'
  | 'cheques'
  | 'receivables'
  | 'variance'
  | 'month-close'
  | 'month-financial'
  | 'result'
  | 'personal-differences'
  | 'bank-statement'
  | 'bank-receipt'
  | 'card-settlement'
  | 'bank-movement'
  | 'employee-statement'
  | 'hour-bank'
  | 'pay-config'
  | 'special-draws'
  | 'clock'
  | 'my-transactions'
  | 'my-hours'
  | 'operator-transactions'
  | 'hours'
  | 'time'
  | 'time-detail'
  | 'operators'
  | 'assignments'
  | 'accounts'
  | 'categories'
  | 'products'
  | 'holidays'
  | 'settings'
  | 'members'
  | 'employee-new'
  | 'offboard'
  | 'offboard-member';
export type WorkMode = 'management' | 'shift';
export type DestinationOwner = WorkMode | 'shared';
export interface Destination {
  readonly key: DestinationKey;
  readonly path: string;
  readonly title: string;
  readonly owner: DestinationOwner;
  readonly milestone: number;
  readonly group?: string;
  readonly memberOnly?: boolean;
  readonly fallback?: string;
}
const item = (
  key: DestinationKey,
  path: string,
  title: string,
  owner: DestinationOwner,
  milestone: number,
  group?: string,
  fallback?: string,
): Destination => ({ key, path, title, owner, milestone, group, fallback });
/** Exhaustive catalog map. Templates match only validated ids/calendar segments, never prefixes. */
export const destinations: readonly Destination[] = [
  item('queue', '/gestao/fila', 'Fila de trabalho', 'management', 7, 'Gestão'),
  item(
    'approval',
    '/gestao/conferencia/:id',
    'Conferência do fechamento',
    'management',
    7,
    undefined,
    'queue',
  ),
  item(
    'past-shift-new',
    '/gestao/turnos/registrar',
    'Registrar turno esquecido',
    'management',
    7,
    undefined,
    'queue',
  ),
  item(
    'past-shift-move',
    '/gestao/turnos/:id/reposicionar',
    'Reposicionar turno',
    'management',
    7,
    undefined,
    'queue',
  ),
  item('today', '/turno/hoje', 'Hoje', 'shift', 5, 'Meu turno'),
  item('open', '/fechamentos/abrir', 'Abrir dia', 'shared', 5),
  item('close', '/fechamentos/:id', 'Fechar dia', 'shared', 5),
  item('correction', '/fechamentos/:id/correcao', 'Corrigir e reenviar', 'shared', 5),
  item('transactions', '/transacoes', 'Transações', 'shared', 6, 'Gestão'),
  item('create', '/transacoes/nova', 'Nova transação', 'shared', 6, 'Gestão', 'transactions'),
  item(
    'plan-new',
    '/transacoes/cheque-pre-datado/novo',
    'Plano de cheque pré-datado',
    'shared',
    6,
    undefined,
    'transactions',
  ),
  item(
    'plan',
    '/transacoes/cheque-pre-datado/:id',
    'Plano de cheque pré-datado',
    'shared',
    6,
    undefined,
    'transactions',
  ),
  item(
    'safe-deposit',
    '/transacoes/deposito-cofre',
    'Depósito Dinheiro',
    'shared',
    6,
    'Gestão',
    'transactions',
  ),
  item('edit', '/transacoes/:id', 'Transação', 'shared', 6, undefined, 'transactions'),
  item('clients', '/clientes', 'Clientes', 'shared', 10, 'Cadastros'),
  item(
    'statement',
    '/clientes/:id/extrato',
    'Extrato do cliente',
    'shared',
    6,
    undefined,
    'clients',
  ),
  item('payment', '/clientes/:id/receber', 'Receber pagamento', 'shared', 6, undefined, 'clients'),
  item('dashboard', '/relatorios/dashboard', 'Dashboard', 'management', 8, 'Relatórios', 'queue'),
  item(
    'ledger',
    '/relatorios/movimento',
    'Movimento da conta',
    'management',
    8,
    'Relatórios',
    'queue',
  ),
  item('fiado', '/relatorios/saldo-fiado', 'Saldo fiado', 'management', 8, 'Relatórios', 'queue'),
  item(
    'aging',
    '/relatorios/fiado-por-idade',
    'Fiado por idade',
    'management',
    8,
    'Relatórios',
    'queue',
  ),
  item(
    'cheques',
    '/relatorios/cheques',
    'Cheques em aberto',
    'management',
    8,
    'Relatórios',
    'queue',
  ),
  item('receivables', '/relatorios/a-receber', 'A receber', 'management', 8, 'Relatórios', 'queue'),
  item(
    'variance',
    '/relatorios/diferencas',
    'Diferenças de caixa',
    'management',
    8,
    'Relatórios',
    'queue',
  ),
  item(
    'month-close',
    '/relatorios/fechamento-mensal/:year/:month',
    'Fechamento mensal',
    'management',
    8,
    'Relatórios',
    'queue',
  ),
  item(
    'month-financial',
    '/relatorios/financeiro-mensal/:year/:month',
    'Relatório financeiro mensal',
    'management',
    8,
    'Relatórios',
    'queue',
  ),
  item(
    'result',
    '/relatorios/resultado',
    'Resultado por classe',
    'management',
    8,
    'Resultado e conciliação',
    'queue',
  ),
  item(
    'personal-differences',
    '/relatorios/diferencas-por-pessoa',
    'Diferenças por pessoa',
    'management',
    8,
    'Resultado e conciliação',
    'queue',
  ),
  item(
    'bank-statement',
    '/relatorios/conciliacao',
    'Conciliação de extrato',
    'management',
    8,
    'Resultado e conciliação',
    'queue',
  ),
  item(
    'card-settlement',
    '/relatorios/lotes',
    'Lotes de cartão e PIX',
    'management',
    8,
    'Resultado e conciliação',
    'queue',
  ),
  item(
    'bank-movement',
    '/relatorios/movimentos-bancarios',
    'Recolhimento e banco',
    'management',
    8,
    'Resultado e conciliação',
    'queue',
  ),
  item(
    'bank-receipt',
    '/relatorios/recebimentos/:id',
    'Recebimento bancário',
    'management',
    8,
    undefined,
    'bank-statement',
  ),
  item(
    'employee-statement',
    '/gestao/funcionarios/:id/demonstrativo',
    'Demonstrativo do funcionário',
    'management',
    8,
    undefined,
    'operators',
  ),
  item(
    'hour-bank',
    '/gestao/funcionarios/:id/banco-de-horas',
    'Banco de horas do funcionário',
    'management',
    8,
    undefined,
    'operators',
  ),
  item(
    'pay-config',
    '/gestao/funcionarios/:id/remuneracao',
    'Comissão e categorias',
    'management',
    8,
    undefined,
    'operators',
  ),
  { ...item('clock', '/turno/ponto', 'Ponto', 'shift', 9, 'Meus números'), memberOnly: true },
  item(
    'my-transactions',
    '/turno/minhas-transacoes',
    'Minhas transações',
    'shift',
    9,
    'Meus números',
  ),
  item('my-hours', '/turno/banco-de-horas', 'Meu banco de horas', 'shift', 9, 'Meus números'),
  item(
    'operator-transactions',
    '/gestao/operadores/:id/transacoes',
    'Transações do operador',
    'management',
    9,
    undefined,
    'operators',
  ),
  item(
    'hours',
    '/gestao/ponto/banco-de-horas',
    'Banco de horas',
    'management',
    9,
    undefined,
    'time',
  ),
  item('time-detail', '/gestao/ponto/:id', 'Registro de ponto', 'management', 9, undefined, 'time'),
  item('time', '/gestao/ponto', 'Gestão de ponto', 'management', 9, 'Ponto'),
  item('operators', '/gestao/operadores', 'Operadores', 'management', 10, 'Cadastros'),
  item(
    'assignments',
    '/gestao/contas-dos-operadores',
    'Contas dos operadores',
    'management',
    10,
    'Cadastros',
  ),
  item('accounts', '/gestao/contas', 'Contas', 'management', 10, 'Cadastros'),
  item('categories', '/gestao/categorias', 'Categorias e tipos', 'management', 10, 'Cadastros'),
  item('products', '/gestao/produtos', 'Produtos', 'management', 10, 'Cadastros'),
  item('holidays', '/gestao/feriados', 'Feriados', 'management', 10, 'Cadastros'),
  item('settings', '/gestao/configuracoes', 'Configurações', 'management', 10, 'Cadastros'),
  item('members', '/gestao/membros', 'Membros da filial', 'management', 10, 'Cadastros'),
  item(
    'special-draws',
    '/gestao/sorteios-especiais',
    'Sorteios especiais',
    'management',
    8,
    'Cadastros',
  ),
  item(
    'employee-new',
    '/gestao/funcionarios/novo',
    'Adicionar funcionário',
    'management',
    11,
    undefined,
    'operators',
  ),
  item(
    'offboard',
    '/gestao/funcionarios/:id/desligar',
    'Desligar funcionário',
    'management',
    11,
    undefined,
    'operators',
  ),
  item(
    'offboard-member',
    '/gestao/membros/:id/desligar',
    'Desligar funcionário',
    'management',
    11,
    undefined,
    'members',
  ),
];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function matchDestination(path: string): Destination | null {
  const parts = path.split('/');
  return (
    destinations.find((destination) => {
      const template = destination.path.split('/');
      return (
        parts.length === template.length &&
        template.every((part, index) => {
          const value = parts[index] ?? '';
          if (part === ':id') return uuid.test(value);
          if (part === ':year') return /^\d{4}$/.test(value) && Number(value) >= 1;
          if (part === ':month') return /^(?:[1-9]|0[1-9]|1[012])$/.test(value);
          return part === value;
        })
      );
    }) ?? null
  );
}
export function defaultMode(role: Role): WorkMode {
  return role === 'Member' ? 'shift' : 'management';
}
export function homeKey(mode: WorkMode): string {
  return mode === 'management' ? 'queue' : 'today';
}
export function canEnter(destination: Destination, role: Role): boolean {
  return (
    !(destination.owner === 'management' && role === 'Member') &&
    !(destination.memberOnly && role !== 'Member')
  );
}
export function destinationMode(
  destination: Destination,
  role: Role,
  restored?: WorkMode,
): WorkMode {
  return destination.owner === 'shared'
    ? role === 'Member'
      ? 'shift'
      : (restored ?? defaultMode(role))
    : destination.owner;
}
export function menuDestinations(role: Role, mode: WorkMode) {
  const visible = destinations.filter(
    (d) =>
      d.group &&
      canEnter(d, role) &&
      (d.owner === mode ||
        (d.owner === 'shared' &&
          (mode === 'management' ||
            ['create', 'transactions', 'safe-deposit', 'clients'].includes(d.key)))),
  );
  const shift: readonly DestinationKey[] = [
    'today',
    'create',
    'transactions',
    'clients',
    'safe-deposit',
    'clock',
    'my-transactions',
    'my-hours',
  ];
  const admin: readonly DestinationKey[] = [
    'operators',
    'assignments',
    'accounts',
    'clients',
    'categories',
    'products',
    'holidays',
    'settings',
    'members',
    'special-draws',
  ];
  const groups: Record<string, number> = {
    Gestão: 0,
    Relatórios: 1,
    'Resultado e conciliação': 2,
    Ponto: 3,
    Cadastros: 4,
  };
  return visible.sort((a, b) =>
    mode === 'shift'
      ? shift.indexOf(a.key) - shift.indexOf(b.key)
      : groups[a.group!]! - groups[b.group!]! ||
        (a.group === 'Cadastros' ? admin.indexOf(a.key) - admin.indexOf(b.key) : 0),
  );
}
export function fallbackPath(destination: Destination, mode: WorkMode): string {
  return destinations.find((d) => d.key === (destination.fallback ?? homeKey(mode)))!.path;
}
export function resolveMode(
  destination: Destination,
  role: Role,
  linked: boolean,
  restored?: WorkMode,
): WorkMode {
  const mode = destinationMode(destination, role, restored);
  return mode === 'shift' && role !== 'Member' && !linked ? 'management' : mode;
}
