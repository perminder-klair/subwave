// A show with a DJ Hot Mix block, for the tests: the settings save takes no such
// field yet (hot-mix-lock.test.ts), so the block goes into the settings cache
// beside what was saved. Imported after the test has set its STATE_DIR.

type Patch = Record<string, unknown> & { shows: Array<Record<string, unknown> & { id: string }> };

/** settings.update(patch), then each show's `hotMix` put on its cached row. */
export async function updateWithHotMix(patch: Patch) {
  const settings = await import('../../src/settings.js');
  const { setCache } = await import('../../src/settings/store.js');
  const saved = await settings.update({ ...patch, shows: patch.shows.map(({ hotMix: _, ...show }) => show) } as never);
  const now = settings.get();
  setCache({ ...now, shows: now.shows.map((s: { id: string }) => {
    const hotMix = patch.shows.find((p) => p.id === s.id)?.hotMix;
    return hotMix == null ? s : { ...s, hotMix };
  }) } as never);
  return saved;
}
