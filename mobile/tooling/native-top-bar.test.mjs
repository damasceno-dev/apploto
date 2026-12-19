import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearTopBar, receiptAbove } from './native-top-bar.mjs';

test('a target is dragged down only while its top is above the top of the shell scroll viewport', () => {
  const step = clearTopBar('close-input-x-calc');
  assert.deepEqual(step.runFlow.when, { visible: { id: 'branch-content' } });
  const [loop] = step.runFlow.commands;
  assert.deepEqual(loop.repeat.while, {
    notVisible: { id: 'close-input-x-calc', below: { id: 'branch-content' } },
  });
  assert.equal(loop.repeat.times, 3);
  // Content moves down (the finger travels down the screen), never a fling that could overshoot.
  const [swipe] = loop.repeat.commands;
  assert.deepEqual(swipe.swipe, { start: '50%, 40%', end: '50%, 60%', duration: 400 });
});

test('a receipt rendered at the top is searched upward, waiting up to the given time', () => {
  assert.deepEqual(receiptAbove('detail-receipt'), {
    scrollUntilVisible: { element: { id: 'detail-receipt' }, direction: 'UP', timeout: 60000 },
  });
  assert.equal(receiptAbove('x', 5000).scrollUntilVisible.timeout, 5000);
});
