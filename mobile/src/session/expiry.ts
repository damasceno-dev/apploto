// Scheduling hint only. No claims are trusted for identity, role or business time.
// Native runtimes need not provide atob. JSON keys and the NumericDate are ASCII.
export function expiryHint(token: string): number | null {
  const parts = token.split('.');
  const body = parts[1];
  if (parts.length !== 3 || !body || body.length > 16000) return null;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let bits = 0,
    buffer = 0,
    json = '';
  for (const char of body) {
    const value = alphabet.indexOf(char);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      json += String.fromCharCode((buffer >>> bits) & 255);
    }
  }
  try {
    const exp: unknown = JSON.parse(json)?.exp;
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}
