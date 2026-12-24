// The settings a page edits, each change saved on top of the saved ones. A change made before they were read waits for
// them: saving the page's defaults instead would replace what the user has saved, the GitHub token included.
export function createSettingsDraft<T extends object>(
  defaults: T,
  read: () => Promise<T>,
  save: (values: T) => Promise<T>,
) {
  let latest = defaults;
  let changes: Partial<T> = {};
  let reading: Promise<T> | null = null;
  let saves = 0;
  const load = () =>
    (reading ??= read().then(
      (saved) => (latest = { ...saved, ...changes }),
      (error: unknown) => {
        reading = null; // The next change tries again.
        throw error;
      },
    ));
  return {
    load,
    // The values to show at once, and what was saved. `newest` is false when a later change is already on its way.
    change(next: Partial<T>) {
      changes = { ...changes, ...next };
      latest = { ...latest, ...next };
      const run = ++saves;
      const saved = load()
        .then(() => save(latest))
        .then((values) => {
          const newest = run === saves;
          if (newest) latest = values;
          return { values, newest };
        });
      return { shown: latest, saved };
    },
  };
}
