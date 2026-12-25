import { reportFailure } from './config/error-tracking';

const store = process.env.NEXT_PUBLIC_LOTO_ERROR_STORE;
if (store) {
  window.addEventListener('error', () => void reportFailure(store, 'BrowserError'));
  window.addEventListener(
    'unhandledrejection',
    () => void reportFailure(store, 'UnhandledRejection'),
  );
}
