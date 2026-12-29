/**
 * Why an API address cannot be used, or null when it can. One rule for the build (app.config.ts,
 * which reads this file) and the running app: absolute http(s), no user, password, query or
 * fragment; HTTPS unless plain HTTP is allowed (development only).
 */
export function apiUrlProblem(value: unknown, allowHttp: boolean): string | null {
  if (typeof value !== 'string' || !value.trim())
    return 'A API do aplicativo não está configurada.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'A URL da API é inválida.';
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return 'A URL da API é inválida.';
  if (url.protocol === 'http:' && !allowHttp) return 'A API deve usar HTTPS.';
  return null;
}

export function validateApiBaseUrl(value: unknown): string {
  const problem = apiUrlProblem(value, __DEV__);
  if (problem) throw new Error(problem);
  return new URL(value as string).toString().replace(/\/$/, '');
}
// The app shell alone reads configuration. Shared never reads Expo environment variables.
export function readApiConfiguration(): string {
  return validateApiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL);
}
