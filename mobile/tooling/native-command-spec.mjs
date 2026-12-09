// The identity of one flow command as a runner ran it: the SHA-256 of its canonical JSON with its
// own assertion label left out. The UIAutomator runner records it for every command it runs; the
// proof verifier recomputes it from the flow, so a recorded action on another target never passes
// for the flow's own.
import { createHash } from 'node:crypto';

const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(',')}}`
      : JSON.stringify(value);

export function commandSpec(command) {
  let plain = command;
  if (command && typeof command === 'object') {
    const [name] = Object.keys(command);
    const arg = command[name];
    if (arg && typeof arg === 'object' && !Array.isArray(arg) && 'label' in arg)
      plain = {
        [name]: Object.fromEntries(Object.entries(arg).filter(([key]) => key !== 'label')),
      };
  }
  return createHash('sha256').update(canonical(plain)).digest('hex');
}
