import { timeoutManager } from '@tanstack/react-query';

// Native AsyncStorage has no Jest binding; tests that read it use the package's documented mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// TanStack Query schedules a 5-minute garbage-collection timer for a query whose last fetch settles
// after its screen unmounted (a post-decision reread that outlives a test). Those timers still fire
// while tests run, but must not hold the Jest process open once the run is over.
const unref = <T>(timer: T): T => {
  (timer as { unref?: () => void }).unref?.();
  return timer;
};
timeoutManager.setTimeoutProvider({
  setTimeout: (callback, delay) => unref(setTimeout(callback, delay)),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: (callback, delay) => unref(setInterval(callback, delay)),
  clearInterval: (id) => clearInterval(id),
});
