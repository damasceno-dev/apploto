import { describe, expect, it } from 'vitest';
import { readCapability } from '@/client/account/capability';

const token = 'A'.repeat(21) + '_-' + 'b'.repeat(20);
const at = (pathname: string, hash = '', search = '') => ({ pathname, hash, search });

describe('capability links', () => {
  it('reads exactly one well-formed token from the fragment of its own route', () => {
    expect(readCapability('/invitation', at('/invitation', `#token=${token}`))).toEqual({
      kind: 'token',
      token,
    });
    expect(readCapability('/reset-password', at('/reset-password', `#token=${token}`))).toEqual({
      kind: 'token',
      token,
    });
  });

  it('treats an absent fragment as missing (a reload after cleanup)', () => {
    expect(readCapability('/invitation', at('/invitation'))).toEqual({ kind: 'missing' });
    expect(readCapability('/invitation', at('/invitation', '#'))).toEqual({ kind: 'missing' });
  });

  it('refuses the wrong route, repeated, malformed, oversized and query-string tokens', () => {
    const invalid = { kind: 'invalid' };
    expect(readCapability('/reset-password', at('/invitation', `#token=${token}`))).toEqual(
      invalid,
    );
    expect(
      readCapability('/invitation', at('/invitation', `#token=${token}&token=${token}`)),
    ).toEqual(invalid);
    expect(readCapability('/invitation', at('/invitation', '#token=short'))).toEqual(invalid);
    expect(readCapability('/invitation', at('/invitation', `#token=${token}x`))).toEqual(invalid);
    expect(readCapability('/invitation', at('/invitation', `#code=${token}`))).toEqual(invalid);
    expect(readCapability('/invitation', at('/invitation', `#token=${'a'.repeat(200)}`))).toEqual(
      invalid,
    );
    expect(readCapability('/invitation', at('/invitation', '', `?token=${token}`))).toEqual(
      invalid,
    );
    expect(
      readCapability('/invitation', at('/invitation', `#token=${token}`, `?token=${token}`)),
    ).toEqual(invalid);
    expect(readCapability('/invitation', at('/invitation', `#token=${token}=`))).toEqual(invalid);
  });
});
