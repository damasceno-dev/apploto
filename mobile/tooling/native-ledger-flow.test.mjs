import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('ledger journeys reach the cheque card only through the step that finds and centres it', async () => {
  const source = await readFile(new URL('./native-ledger-flow.mjs', import.meta.url), 'utf8');
  const step = source.slice(source.indexOf('const chequeCard = () => ['));
  const body = step.slice(0, step.indexOf('];'));
  // The step itself: found, centred on iOS, then waited for.
  assert.match(
    body,
    /find\(\{ id: 'cheque-card' \}\),\s+\.\.\.\(os === 'ios' \? \[center\('cheque-card', true\)\] : \[\]\),\s+wait\('cheque-card', 60000\)/,
  );
  // Nowhere else is the card waited for, searched or centred on its own.
  const elsewhere = source.replace(body, '');
  assert.doesNotMatch(elsewhere, /'cheque-card'/);
  assert.equal(source.match(/\.\.\.chequeCard\(\)/g)?.length, 3);
});
