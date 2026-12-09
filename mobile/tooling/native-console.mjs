// Records the app's console errors while a flow runs (read only, through the owned Metro's
// debugger): attaches to the app on one device, again after each restart of it, and appends one JSON
// line per attachment and per `console.error` or uncaught exception, with the first frame outside
// React and the console plumbing, so a run shows what the app complained about and from where.
// A simulator is known by its own name: another booted one may have the app open too.
//   node mobile/tooling/native-console.mjs ios <metro-url> <out.jsonl> <simulator name>
//   node mobile/tooling/native-console.mjs android <metro-url> <out.jsonl>
import { appendFileSync } from 'node:fs';

const [os, metro, out, simulator] = process.argv.slice(2);
if (
  !['ios', 'android'].includes(os) ||
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(metro ?? '') ||
  !out ||
  (os === 'ios') !== !!simulator
)
  throw new Error('Use ios|android <loopback Metro URL> <out.jsonl> [simulator name, on ios].');
const mine = (target) =>
  os === 'ios'
    ? target.deviceName === simulator
    : /sdk_gphone|android/i.test(`${target.deviceName} ${target.title}`);
const write = (line) => appendFileSync(out, JSON.stringify(line) + '\n', { mode: 0o600 });
const plumbing =
  /react-native\/Libraries\/(Renderer|Core|LogBox)|react-devtools|js-polyfills|@expo\/log-box|\/react\/cjs\//;

/** The source of the first frame that is not React's own or the console's. */
async function originOf(frames) {
  try {
    const response = await fetch(`${metro}/symbolicate`, {
      method: 'POST',
      body: JSON.stringify({
        stack: frames.map((f) => ({
          file: f.url,
          lineNumber: f.lineNumber + 1,
          column: f.columnNumber,
          methodName: f.functionName || '(anonymous)',
        })),
      }),
    });
    const { stack = [] } = await response.json();
    const frame = stack.find((f) => f.file && !plumbing.test(f.file));
    return frame
      ? `${frame.file.replace(/^.*\/node_modules\//, '').replace(/^.*\/mobile\/src\//, 'src/')}:${frame.lineNumber}`
      : null;
  } catch {
    return null;
  }
}
const attached = new Map();
async function poll() {
  let targets = [];
  try {
    targets = await (await fetch(`${metro}/json/list`)).json();
  } catch {
    return;
  }
  for (const target of targets) {
    const key = target.webSocketDebuggerUrl;
    if (!key || attached.has(key) || !mine(target)) continue;
    // Metro accepts a debugger only from its own origin.
    const socket = new WebSocket(key, { headers: { Origin: metro } });
    attached.set(key, socket);
    const gone = () => attached.delete(key);
    socket.onopen = () => {
      write({ at: new Date().toISOString(), event: 'attached', app: target.appId });
      // Enabling the runtime replays what the app logged before this attachment.
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }));
    };
    socket.onmessage = async ({ data }) => {
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        return;
      }
      const error =
        event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error'
          ? {
              text: (event.params.args ?? [])
                .map((a) => String(a.value ?? a.description ?? a.type))
                .join(' ')
                .slice(0, 2000),
              frames: event.params.stackTrace?.callFrames ?? [],
            }
          : event.method === 'Runtime.exceptionThrown'
            ? {
                text: String(
                  event.params.exceptionDetails?.exception?.description ??
                    event.params.exceptionDetails?.text,
                ).slice(0, 2000),
                frames: event.params.exceptionDetails?.stackTrace?.callFrames ?? [],
              }
            : null;
      if (!error) return;
      const at = new Date(event.params.timestamp ?? Date.now()).toISOString();
      write({ at, event: 'error', text: error.text, origin: await originOf(error.frames) });
    };
    socket.onclose = gone;
    socket.onerror = gone;
  }
}
await poll();
setInterval(poll, 1000);
