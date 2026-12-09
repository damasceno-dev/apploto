import { nativeDeviceStore } from '../../src/storage/native';
import { deferred } from './support';

/**
 * How the device is stopped at its `nth` step: that step answered late with what it found when asked,
 * the others going on (`hold`); every step from that one on waiting, then done in the order asked, as a
 * slow device does (`slow`); or the copy that read found answered once as what cannot be parsed
 * (`corrupt`).
 */
export type Stop = 'hold' | 'slow' | 'corrupt';

/**
 * Stops the device's steps for the texts forms keep (`loto.draft.` keys), counted from `stop(nth, how)`
 * in the order they are asked: with `hold` and `slow`, reads, writes and removals count; with
 * `corrupt`, only reads that find a copy (a device does not make one up where there is none). `go()`
 * lets what was stopped finish; `done()` lets it finish and puts the device back as it was.
 */
export function deviceSteps() {
  const read = nativeDeviceStore.getItem as jest.Mock;
  const write = nativeDeviceStore.setItem as jest.Mock;
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const writing = write.getMockImplementation()!;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let on = false;
  let nth = 0;
  let how: Stop = 'hold';
  let counted = 0;
  let stopped: 'read' | 'write' | 'remove' | null = null;
  let released = false;
  let applied = false;
  /** Counts a step when it is asked; true: it is stopped. */
  const step = (kind: 'read' | 'write' | 'remove', key: string) => {
    if (!on || !key.startsWith('loto.draft.') || (how === 'corrupt' && kind !== 'read'))
      return false;
    counted++;
    if (how === 'slow' ? counted < nth : counted !== nth) return false;
    stopped ??= kind;
    return true;
  };
  /** A stopped step waits for `go()`: it was applied only if it was asked before then. */
  const held = async () => {
    if (!released) applied = true;
    await gate.promise;
  };
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (on && how === 'corrupt') {
      const raw = await reading(key, ...rest);
      if (raw === null || !step('read', key)) return raw;
      applied = true;
      return '{not json';
    }
    const stop = step('read', key);
    if (stop && how === 'slow') await held();
    const raw = await reading(key, ...rest);
    if (stop && how === 'hold') await held();
    return raw;
  });
  write.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (step('write', key)) await held();
    return writing(key, ...rest);
  });
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (step('remove', key)) await held();
    return removing(key, ...rest);
  });
  const release = () => {
    released = true;
    gate.resolve();
  };
  return {
    stop(at: number, as: Stop) {
      on = true;
      nth = at;
      how = as;
    },
    go: release,
    /** How many steps were counted since `stop`. */
    get counted() {
      return counted;
    },
    /** The kind of the first step stopped (null: none was). */
    get stopped() {
      return stopped;
    },
    /** A step waited for `go()`, or a read answered what cannot be parsed. */
    get applied() {
      return applied;
    },
    done() {
      release();
      read.mockImplementation(reading);
      write.mockImplementation(writing);
      removal.mockImplementation(removing);
    },
  };
}

/** 1…n. */
export const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
