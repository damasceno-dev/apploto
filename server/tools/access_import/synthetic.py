"""Write a deterministic SYNTHETIC Access export (Mestre BE/FE 1.5.0 or Windows profile).

Every name, document and value is invented. The file reproduces the shapes the go-live import
must handle in a real lotérica export, so tests, the demo and the owner's guide can rehearse the
whole day without customer data:

* ``lco_origem = 0`` on every ordinary row (Access default for "no installment plan"), a cheque
  plan whose rows carry the first installment's ``lco_id`` and single cheques without a client;
* fiado kept the Access way: sales (``id_tipo 2``, Negativo) and payments (``id_tipo 23``,
  Positivo) on the cashbox's ``<conta>_Fiado`` account, never a paid flag;
* daily counts whose recorded *Diferença Caixa* (``prod 13``) follows the Access ``FrmCaixa``
  formula, report/fee slots (``prod 7/12/14``), one excess-precision value, one test-like row,
  one fiado sale typed directly on a cashbox and one cash deposit (``id_tipo 3``);
* attendance, hour-bank, monthly-report, special-draw, deletion-log and lock-date rows.

Usage (the output directory must not exist; its parent must)::

    python3 server/tools/access_import/synthetic.py /tmp/loto-synthetic-export
    python3 server/tools/access_import/synthetic.py /tmp/out --profile windows
"""
import argparse
import csv
import datetime as dt
from decimal import Decimal
from pathlib import Path

import source

FIRST_DAY = dt.date(2026, 11, 1)
LAST_DAY = dt.date(2026, 11, 14)
ANCHOR_DAY = FIRST_DAY - dt.timedelta(days=1)
LOCK_DAY = LAST_DAY  # the shop closes its last Access day before exporting (owner guide)

CATEGORIES = [
    ('1', 'Receita', 'Positivo'), ('2', 'Crédito Banco', 'Positivo'), ('3', 'Entradas', 'Positivo'),
    ('4', 'Despesas Administrativas', 'Negativo'), ('5', 'Despesas Comerciais', 'Negativo'),
    ('6', 'Despesas Pessoal', 'Negativo'), ('7', 'Despesas Financeiras', 'Negativo'),
    ('8', 'Débito Banco', 'Negativo'), ('9', 'Saídas', 'Negativo'),
]
TYPES = [
    ('2', 'Cliente', '9'), ('3', 'Depósito Dinheiro', '9'), ('4', 'Cartão de Crédito', '9'),
    ('15', 'Depósito Cheque', '9'), ('16', 'PIX', '9'), ('17', 'Cartão de Débito', '9'),
    ('23', 'Cliente', '3'), ('24', 'Pgto Prêmio', '9'), ('28', 'Outras Despesas', '5'),
    ('29', 'Água', '4'),
]
PRODUCTS = [
    ('1', 'Fiado'), ('2', 'Telesena'), ('3', 'Raspadinha'), ('4', 'Jogos'), ('5', 'Loteria Especial'),
    ('6', 'Dinheiro'), ('7', 'Tarifa Bolão'), ('8', 'Total Caixa'), ('9', 'Horas'), ('10', 'Falta'),
    ('11', 'Federal'), ('12', 'Operador'), ('13', 'Diferença Caixa'), ('14', 'Tarifa Especial'),
]
TERMINALS = {'6': 'Caixa Sintético 1', '7': 'Caixa Sintético 2'}
TABS = {'11': '6', '12': '7'}
CLIENTS = [str(n) for n in range(1, 6)]
PHYSICAL = ['2', '3', '4', '11', '6']


def stamp(day, hour=0, minute=0):
    return dt.datetime(day.year, day.month, day.day, hour, minute).strftime('%Y/%m/%d %H:%M:%S')


def money(value):
    return format(Decimal(value).quantize(Decimal('0.01')), 'f')


def build():
    """Return {table: [rows]} for the Mestre profile, in schema column order."""
    days = [FIRST_DAY + dt.timedelta(days=n) for n in range((LAST_DAY - FIRST_DAY).days + 1)]
    tables = {name: [] for name in source.SCHEMAS}
    tables['TblCategoria'] = [list(row) for row in CATEGORIES]
    tables['TblTipoCategoria'] = [list(row) for row in TYPES]
    tables['TblProduto'] = [list(row) for row in PRODUCTS]
    tables['TblContas'] = [[k, v, '', '', 'Terminal'] for k, v in TERMINALS.items()]
    tables['TblContas'] += [[k, TERMINALS[v] + '_Fiado', '', '', 'Fiado'] for k, v in TABS.items()]
    tables['TblContas'].append(['9', 'Banco Sintético', '0001', '12345-6', 'Conta Corrente'])
    tables['TblClientes'] = [
        [c, f'Cliente Sintético {c}', '', '', '', '', '', '', '', stamp(ANCHOR_DAY)] for c in CLIENTS]
    tables['TblTelefones'] = [['1', '(11) 90000-0000', '1']]
    tables['TblUsuario'] = [
        ['1', 'Operadora Sintética Um', 'senha-sintetica', '0', 'Operador', '6'],
        ['2', 'Operador Sintético Dois', 'senha-sintetica', '0', 'Operador', '7'],
        ['3', 'Gerente Sintética', 'senha-sintetica', '0', 'Administrador', ''],
    ]
    tables['TblConfiguracao'] = [['1', stamp(LOCK_DAY)]]
    tables['TblItemRel'] = [['1', 'Salário', 'Provento', '1'], ['2', 'Vale Transporte', 'Desconto', '2']]
    tables['TblRelMensal'] = [['1', '1', '1800.00', '6', '11'], ['2', '2', '120.00', '6', '11']]
    tables['TblLoteriaEspecial'] = [
        ['1', 'Especial Sintética', 'Mega', stamp(FIRST_DAY), stamp(dt.date(2026, 12, 31)), '1000000', '9001']]
    tables['TblLogExclusao'] = [
        ['1', stamp(FIRST_DAY, 10), '6', '9.99', '9', '16', 'Lançamento sintético excluído', '', stamp(FIRST_DAY), stamp(FIRST_DAY), '']]
    tables['TblVersaoBE'] = [['1', '1.5.0', stamp(ANCHOR_DAY)]]
    tables['TblVersaoFE'] = [['1', '1.5.0', stamp(ANCHOR_DAY), stamp(ANCHOR_DAY)]]

    lanc, stock, ponto, horas = [], [], [], []
    next_id = {'lco': 1, 'est': 1, 'pon': 1, 'mov': 1}

    def add_lanc(day, value, category, tipo, description, account, sign, client='', due=None, paid='', origin='0'):
        lco_id = str(next_id['lco'])
        next_id['lco'] += 1
        lanc.append([lco_id, stamp(day), value, category, tipo, description, client,
                     stamp(due or day), paid, account, sign, '1', '1', origin, '', stamp(day, 18)])
        return lco_id

    def add_stock(day, product, value, account):
        stock.append([str(next_id['est']), stamp(day), product, value, account, stamp(day, 18)])
        next_id['est'] += 1

    fiado = {tab: Decimal('0') for tab in TABS}
    physical = {t: {'2': Decimal('300'), '3': Decimal('500'), '4': Decimal('1200'),
                    '11': Decimal('150'), '6': Decimal('2000')} for t in TERMINALS}
    for terminal in TERMINALS:
        for product in PHYSICAL:
            add_stock(ANCHOR_DAY, product, money(physical[terminal][product]), terminal)
    for index, day in enumerate(days):
        for position, terminal in enumerate(TERMINALS):
            tab = next(k for k, v in TABS.items() if v == terminal)
            seed = index * 7 + position * 3
            movements = []  # (value, sign) for this cashbox, as Access sums them unsigned
            report = Decimal(1500 + 37 * seed % 400)
            fees = Decimal('0')
            def row(value, category, tipo, text, **kw):
                add_lanc(day, value, category, tipo, text, terminal, kw.pop('sign', 'Negativo'), **kw)
                movements.append(Decimal(value))
            row(money(120 + 11 * seed % 90), '9', '16', 'PIX recebido sintético')
            row(money(80 + 13 * seed % 70), '9', '17', 'Cartão de débito sintético')
            row(money(60 + 5 * seed % 50), '9', '4', 'Cartão de crédito sintético')
            if index % 3 == 0:
                row(money(45), '4', '29', 'Conta de água sintética', paid=stamp(day, 12))
            if index % 4 == 1:
                row(money(200), '9', '24', 'Prêmio pago sintético')
            if index == 2 and position == 0:
                row('35.299999999999997', '9', '16', 'PIX com precisão excedente')
            if index == 3 and position == 1:
                row('1.00', '5', '28', 'teste do sistema')
            if index == 4 and position == 0:
                row(money(500), '9', '3', 'Depósito de dinheiro sintético')
            if index == 5 and position == 1:
                row(money(40), '9', '2', 'Fiado lançado no caixa', client='5')
            if index == 6 and position == 0:
                row(money(250), '9', '15', 'Cheque à vista sintético', due=day + dt.timedelta(days=1))
            if index == 7 and position == 1:
                first = str(next_id['lco'])
                for n in range(3):
                    row(money(300), '9', '15', f'CH PRE ({n + 1}/3)', client='4',
                        due=day + dt.timedelta(days=30 * (n + 1)), origin=first)
            # Fiado the Access way: sales and payments on the cashbox's _Fiado account.
            client = CLIENTS[seed % 3]
            sale = Decimal(30 + 7 * seed % 60)
            add_lanc(day, money(sale), '9', '2', 'Venda fiado sintética', tab, 'Negativo', client=client,
                     due=day + dt.timedelta(days=30))
            payment = Decimal('0')
            if index % 2 == 1:
                payment = Decimal(25 + 3 * seed % 20)
                add_lanc(day, money(payment), '3', '23', 'Pagamento fiado sintético', tab, 'Positivo',
                         client=CLIENTS[(seed + 1) % 3])
            fiado_start = fiado[tab]
            fiado[tab] += sale - payment
            if index % 3 == 2:
                fees += Decimal(40)
                add_stock(day, '7', money(40), terminal)
            if index == 9 and position == 0:
                fees += Decimal(25)
                add_stock(day, '14', money(25), terminal)
            add_stock(day, '12', money(report), terminal)
            # Drawer moves so the Access formula lands on a known difference.
            noise = Decimal('-5.00') if (index, position) == (8, 1) else Decimal('0')
            before = sum(physical[terminal].values())
            stock_moves = {'2': Decimal(-10), '3': Decimal(-20), '4': Decimal(-50), '11': Decimal(0)}
            for product, delta in stock_moves.items():
                physical[terminal][product] += delta
            target_after = before + report + fees - sum(movements) - (fiado[tab] - fiado_start) + noise
            physical[terminal]['6'] = target_after - sum(v for k, v in physical[terminal].items() if k != '6')
            for product in PHYSICAL:
                add_stock(day, product, money(physical[terminal][product]), terminal)
            total_ini = report + fiado_start + before + fees
            total_final = sum(movements) + fiado[tab] + sum(physical[terminal].values())
            add_stock(day, '13', money(total_final - total_ini), terminal)
            # Attendance: one closed day per cashbox person; the hour bank mirrors it.
            pon_id = str(next_id['pon'])
            next_id['pon'] += 1
            ponto.append([pon_id, terminal, stamp(day), stamp(day, 8), stamp(day, 17), '1', '8', '0', '480', '0'])
            if index == 0:
                horas.append([str(next_id['mov']), terminal, stamp(day), '0', 'Ponto', 'Ponto do dia', pon_id])
                next_id['mov'] += 1
    tables['TblLancamentos'] = lanc
    tables['TblEstoque'] = stock
    tables['TblRegistroPonto'] = ponto
    tables['TblMovimentacaoBancoHoras'] = horas
    return tables


def write(output, profile):
    output = Path(output)
    if output.exists():
        raise SystemExit('A pasta de saída já existe; escolha uma nova.')
    if not output.parent.is_dir():
        raise SystemExit('A pasta-mãe da saída precisa existir.')
    tables = build()
    names = source.BASE if profile == 'windows' else list(source.SCHEMAS)
    encoding = 'cp1252' if profile == 'windows' else 'utf-8'
    output.mkdir(mode=0o700)
    for table in names:
        header = source.SCHEMAS[table].split()
        rows = tables[table]
        if table == 'TblRegistroPonto':
            if profile == 'windows':
                rows = [row[:len(header)] for row in rows]
            else:
                header = header + ['pon_totalMinutos', 'pon_saldoMinutos']
        with (output / (table + '.csv')).open('w', encoding=encoding, newline='') as handle:
            writer = csv.writer(handle, lineterminator='\r\n')
            writer.writerow(header)
            writer.writerows(rows)
    return {name: len(tables[name]) for name in names}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('output')
    parser.add_argument('--profile', choices=['mestre-1.5.0', 'windows'], default='mestre-1.5.0')
    args = parser.parse_args()
    counts = write(args.output, args.profile)
    print('Exportação sintética gravada:', ', '.join(f'{k} {v}' for k, v in counts.items()))


if __name__ == '__main__':
    main()
