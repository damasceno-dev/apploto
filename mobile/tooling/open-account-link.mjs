import { spawnSync } from 'node:child_process';
import { loadState } from './native-report-lib.mjs';
import { waitForAccountMail } from './native-account-fixture.mjs';

const [platform, target, statePath, scenario, email] = process.argv.slice(2);
const state = await loadState(statePath);
const allowed = ['invitation', 'reset-password'];
if (
  !['ios', 'android'].includes(platform) ||
  !(platform === 'ios'
    ? /^[a-f0-9-]{36}$/i.test(target ?? '')
    : /^emulator-\d+$/.test(target ?? ''))
)
  throw new Error(
    'Use ios|android <explicit simulator or emulator> <private state> invite|reset|<purpose> [synthetic email].',
  );
const captured =
  allowed.includes(scenario) && email
    ? await waitForAccountMail(state, email, scenario)
    : scenario === 'invite'
      ? state.accountDemo?.pending?.mail
      : scenario === 'reset'
        ? state.accountDemo?.reset?.mail
        : undefined;
if (!captured || !allowed.includes(captured.purpose) || !/^[A-Za-z0-9_-]{43}$/.test(captured.token))
  throw new Error('A captured capability for the selected scenario is required.');
const url = `lotero://${captured.purpose}#token=${captured.token}`;
const opened =
  platform === 'ios'
    ? spawnSync('xcrun', ['simctl', 'openurl', target, url], { stdio: 'ignore', timeout: 20_000 })
    : spawnSync(
        'adb',
        [
          '-s',
          target,
          'shell',
          `am start -a android.intent.action.VIEW -d '${url}' com.example.lotero.development`,
        ],
        { stdio: 'ignore', timeout: 20_000 },
      );
if (opened.status !== 0) throw new Error('The selected device rejected the link launch.');
console.log(`Opened the captured ${captured.purpose} on the selected device.`);
