import csv
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

import source
import synthetic


class SyntheticExportTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.tables = Path(self.temp.name) / 'tables'

    def rows(self, table):
        with (self.tables / (table + '.csv')).open(encoding='utf-8', newline='') as handle:
            return list(csv.DictReader(handle))

    def test_mestre_export_reads_and_carries_the_real_export_shapes(self):
        counts = synthetic.write(self.tables, 'mestre-1.5.0')
        self.assertEqual(19, len(counts))
        report = source.read_source(self.tables, 'mestre-1.5.0', 'utf-8-sig')
        self.assertEqual(19, len(report['tables']))
        ledger = self.rows('TblLancamentos')
        plans = [r for r in ledger if r['lco_origem'] != '0']
        self.assertEqual(3, len(plans))
        self.assertTrue(all(r['lco_origem'] == plans[0]['lco_id'] for r in plans))
        self.assertTrue(any(r['id_tipo'] == '23' and r['lco_sinal'] == 'Positivo' for r in ledger))
        self.assertFalse(any(r['lco_data_pagamento'] for r in ledger if r['id_conta'] in ('11', '12')))
        self.assertIn('35.299999999999997', [r['lco_valor'] for r in ledger])
        accounts = {r['con_id']: r['con_identificacao'] for r in self.rows('TblContas')}
        self.assertEqual(accounts['6'] + '_Fiado', accounts['11'])
        self.assertEqual(synthetic.LAST_DAY.strftime('%Y/%m/%d'), self.rows('TblConfiguracao')[0]['conf_dtfechamento'][:10])

    def test_recorded_difference_follows_the_access_formula(self):
        synthetic.write(self.tables, 'mestre-1.5.0')
        stock = self.rows('TblEstoque')
        recorded = [Decimal(r['est_valor']) for r in stock if r['prod_id'] == '13']
        self.assertEqual(28, len(recorded))
        self.assertEqual([Decimal('-5.00')], [v for v in recorded if v != 0])

    def test_windows_profile_writes_thirteen_tables_and_refuses_an_existing_folder(self):
        synthetic.write(self.tables, 'windows')
        self.assertEqual(13, len(list(self.tables.glob('*.csv'))))
        source.read_source(self.tables, 'windows', 'cp1252')
        with self.assertRaises(SystemExit):
            synthetic.write(self.tables, 'windows')


if __name__ == '__main__':
    unittest.main()
