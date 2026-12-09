/** The jobs on each record of a device store: the last one asked, and the ones before it. */
const lines = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Runs `job` on a device record (named by `record`, in `storage`) after every job asked before it on
 * that record, whichever way those ended: a save asked earlier never lands after a later one, and a
 * read sees what was asked before it.
 */
export function inOrder<T>(storage: object, record: string, job: () => Promise<T>): Promise<T> {
  const all = lines.get(storage) ?? new Map<string, Promise<void>>();
  lines.set(storage, all);
  const run = (all.get(record) ?? Promise.resolve()).then(job);
  const done: Promise<void> = run.then(
    () => undefined,
    () => undefined,
  );
  all.set(record, done);
  void done.then(() => {
    if (all.get(record) === done) all.delete(record);
  });
  return run;
}
