import AsyncStorage from '@react-native-async-storage/async-storage';
import { configure } from '@testing-library/react-native';

// A file's first test also loads the screens it renders; on a slow or busy machine that takes far
// longer than the library's one-second default, so every UI test waits up to ten seconds.
configure({ asyncUtilTimeout: 10000 });

// A screen that reads the device again and again, in a chain of promises that never ends, keeps every
// timer from firing: its test would neither fail nor time out, and the worker would run out of memory.
// Past this many reads in one test, reads are left unanswered, which ends such a loop, and the test
// fails, saying why.
const MOST_READS = 5000;
let reads = 0;
let reading: ((...args: unknown[]) => unknown) | undefined;
beforeEach(() => {
  reads = 0;
  const read = AsyncStorage.getItem;
  reading = jest.isMockFunction(read) ? read.getMockImplementation() : undefined;
  const answer = reading;
  if (!answer) return;
  (read as jest.Mock).mockImplementation((...args: unknown[]) =>
    ++reads > MOST_READS ? new Promise<never>(() => undefined) : answer(...args),
  );
});
afterEach(() => {
  if (reading) (AsyncStorage.getItem as jest.Mock).mockImplementation(reading);
  if (reads > MOST_READS)
    throw new Error(
      `The device was read more than ${MOST_READS} times in this test: a screen reads it in a loop.`,
    );
});
