import {
  crashEnvelope,
  errorType,
  framesOf,
  installCrashReporting,
  parseDsn,
  resetCrashReportingForTests,
} from '@/config/crash-reporting';
import { releaseIdentity, releaseLabel } from '@/config/release';

const DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42';

describe('crash reporting (mobile M12.5)', () => {
  afterEach(() => resetCrashReportingForTests());

  it('is off without a key, or with a malformed one, and sends nothing', () => {
    const send = jest.fn();
    const utils = { getGlobalHandler: jest.fn(), setGlobalHandler: jest.fn() };
    expect(installCrashReporting('', 'ios', send as never, utils)).toBe(false);
    expect(installCrashReporting(undefined, 'ios', send as never, utils)).toBe(false);
    expect(installCrashReporting('http://abc@host/1', 'ios', send as never, utils)).toBe(false);
    expect(utils.setGlobalHandler).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('never sends the message, CPF, tokens, links, e-mails or typed numbers', () => {
    const error = new Error(
      'CPF 123.456.789-09 token eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl link https://app.x/invitation#token=abc digitado 98765',
    );
    error.stack = [
      String(error),
      '    at submit (https://host/index.bundle?platform=ios&token=secret:10:20)',
      '    at fulano@example.com (file:///app/12345678901.js:3:4)',
      '    at Bearer abcdefghijklmnop (main.jsbundle:5:6)',
    ].join('\n');
    const body = crashEnvelope(error, parseDsn(DSN)!, releaseIdentity(null), 'ios', true);
    for (const leaked of [
      '123.456.789-09',
      'eyJhbGciOi',
      'invitation',
      'token=',
      'secret',
      'fulano',
      '98765',
      '12345678901',
      'abcdefghijklmnop',
      'digitado',
    ])
      expect(body).not.toContain(leaked);
    expect(body).toContain('"type":"Error"');
    expect(body).toContain('"environment":"development"');
  });

  it('installs once, keeps the previous handler and reports to the DSN envelope', () => {
    const previous = jest.fn();
    let handler: ((e: unknown, fatal?: boolean) => void) | null = null;
    const utils = {
      getGlobalHandler: () => previous,
      setGlobalHandler: (h: typeof handler) => {
        handler = h;
      },
    };
    const send = jest.fn().mockResolvedValue({ ok: true });
    expect(installCrashReporting(DSN, 'android', send as never, utils as never)).toBe(true);
    expect(installCrashReporting(DSN, 'android', send as never, utils as never)).toBe(false);
    handler!(new TypeError('x'), true);
    expect(previous).toHaveBeenCalledWith(expect.any(TypeError), true);
    expect(send).toHaveBeenCalledWith(
      'https://o1.ingest.sentry.io/api/42/envelope/',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('reads frames only after the exact header: bundle file, line and column, no names', () => {
    const error = new Error('m');
    error.stack = [
      'Error: m',
      '    at submit (address at index.android.bundle:1:2345)',
      '    at other (/Users/someone/project/file.js:3:4)',
    ].join('\n');
    expect(framesOf(error)).toEqual([
      { filename: '?', lineno: 3, colno: 4 },
      { filename: 'index.android.bundle', lineno: 1, colno: 2345 },
    ]);
    const unknown = new Error('m');
    unknown.stack = 'something else\n    at a (main.jsbundle:1:2)';
    expect(framesOf(unknown)).toEqual([]);
  });

  it('sends nothing taken from the error: name, multiline message, frame-shaped text', () => {
    const capability = 'Q2FwYWJpbGl0eS1zaGFwZWQtdmFsdWUtNDMtY2hhcnM';
    const typed = 'Maria Souza';
    const password = 'Senha#Secreta9';
    const error = new TypeError(
      `falhou para ${typed}\n    at ${typed} (Rua das Flores 12:1:2)\n    at x (main.jsbundle:9:9) ${password}`,
    );
    error.name = capability;
    error.stack = `${String(error)}\n    at real (main.jsbundle:5:6)`;
    const body = crashEnvelope(error, parseDsn(DSN)!, releaseIdentity(null), 'ios', true);
    for (const leaked of [capability, typed, 'Maria', 'Rua das Flores', password, 'falhou', 'real'])
      expect(body).not.toContain(leaked);
    expect(errorType(error)).toBe('TypeError');
    expect(body).toContain('"type":"TypeError"');
    expect(JSON.parse(body.split('\n')[2]!).exception.values[0].stacktrace.frames).toEqual([
      { filename: 'main.jsbundle', lineno: 5, colno: 6 },
    ]);
    const plain = new Error('x');
    plain.name = 'AnyIdentifierShapedName';
    expect(errorType(plain)).toBe('Error');
  });
});

describe('release identity', () => {
  it('labels version, build and environment for support', () => {
    expect(
      releaseLabel(
        releaseIdentity({ version: '1.2.0', extra: { appEnv: 'production', buildNumber: '34' } }),
      ),
    ).toBe('Versão 1.2.0 (34) · Produção');
    expect(releaseLabel(releaseIdentity({ version: '1.0.0', extra: { appEnv: 'staging' } }))).toBe(
      'Versão 1.0.0 · Homologação',
    );
    expect(releaseIdentity({ extra: { appEnv: 'other' } }).environment).toBe('development');
  });
});
