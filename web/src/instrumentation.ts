import { errorStore, reportFailure } from './config/error-tracking';

export function onRequestError() {
  return reportFailure(errorStore(process.env.WEB_SENTRY_DSN), 'ServerError');
}
