import { capabilityLinks, parseSystemLink } from '../../src/account/capability';

const token = 'a'.repeat(43);

afterEach(() => {
  capabilityLinks.clear();
  jest.useRealTimers();
});

it.each([
  'lotero://invitation#token=',
  'lotero:///invitation#token=',
  'https://login.example.test/invitation#token=',
])('captures the exact invitation capability from %s', (prefix) => {
  expect(parseSystemLink(prefix + token, 'login.example.test')).toEqual({
    kind: 'capability',
    path: '/invitation',
    token,
  });
});

it.each([
  `lotero://invitation?token=${token}`,
  `lotero://invitation#token=${token}&token=${token}`,
  `lotero://invitation#token=${token}&purpose=reset-password`,
  `lotero://invitation#token=${token}a`,
  `/invitation#token=${token}`,
])('refuses an ambiguous or unsupported capability encoding', (url) => {
  expect(parseSystemLink(url)).toEqual({ kind: 'invalid', path: '/invitation' });
});

it.each([
  `https://login.example.test.evil/invitation#token=${token}`,
  'https://login.example.test//other.example.test/fechamentos',
  'lotero:////other.example.test/fechamentos',
  `lotero://other?next=https://example.test`,
  `lotero://inv%69tation#token=${token}`,
])('strips an untrusted URL before ordinary navigation', (url) => {
  expect(parseSystemLink(url, 'login.example.test')).toEqual({ kind: 'ordinary', path: '/' });
});

it('does not replace an open invitation with a second capability until explicitly chosen', () => {
  jest.useFakeTimers();
  expect(capabilityLinks.receive(`lotero://invitation#token=${token}`)).toBe('/invitation');
  const current = capabilityLinks.get().active;
  expect(capabilityLinks.receive(`lotero://reset-password#token=${'b'.repeat(43)}`)).toBe('');
  expect(capabilityLinks.get().active).toBe(current);
  expect(capabilityLinks.openWaiting()).toBe('/reset-password');
  jest.advanceTimersByTime(15 * 60 * 1000);
  expect(capabilityLinks.get()).toMatchObject({
    active: { kind: 'missing', path: '/reset-password' },
    waiting: null,
  });
});

it('suppresses a warm capability route when the existing leave guard refuses navigation', async () => {
  jest.useFakeTimers();
  const remove = capabilityLinks.guard(async () => false);
  try {
    await expect(capabilityLinks.receive(`lotero://invitation#token=${token}`)).resolves.toBe('');
    expect(capabilityLinks.get()).toEqual({ active: null, waiting: null });
  } finally {
    remove();
  }
});
