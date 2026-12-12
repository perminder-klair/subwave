import { open, withResearchDatabaseWriter, type ResearchWriterContext } from './db.js';
import { compactResearchHistory } from './research-retention.js';
import { pruneOrphanResearchIdentities } from './orphan-retention.js';
import { expireRecycleBin } from './moderation.js';
import { pruneCompletedWikipediaArticlesInDatabase } from './wikipedia-retention.js';
import * as settings from '../settings.js';

process.on('message', async (context: ResearchWriterContext) => {
  let error: string | undefined;
  try {
    await settings.load();
    if (!settings.get().djBehaviour.extendedSleeveNotes) return;
    await withResearchDatabaseWriter(context, () => {
      expireRecycleBin();
      pruneCompletedWikipediaArticlesInDatabase(open());
      if (!settings.get().djBehaviour.sleeveNotesCollectionPaused) {
        compactResearchHistory(open());
        pruneOrphanResearchIdentities(open());
      }
    });
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (process.send) process.send({ error }, () => process.disconnect());
    else process.disconnect();
  }
});
