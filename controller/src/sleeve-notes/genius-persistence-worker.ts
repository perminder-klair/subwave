import { retainGeniusResultInBatches } from './research-repository.js';
import { expandGeniusSamples, registerGeniusTraversal } from './genius-traversal.js';
import type { RecordingForGenius } from './research-repository.js';
import type { SleeveProviderResult } from './provider.js';

type Request = { id: number; kind: 'persist'; recording: RecordingForGenius; result: SleeveProviderResult }
  | { id: number; kind: 'expand'; recordingId: string };

process.on('disconnect', () => process.exit(0));
let queue = Promise.resolve();

process.on('message', (message: Request) => {
  queue = queue.then(async () => {
    const started = performance.now();
    let result: unknown;
    let detail = '';
    if (message.kind === 'persist') {
      await retainGeniusResultInBatches(message.recording, message.result);
      registerGeniusTraversal(message.recording, message.result);
      detail = ` (${message.result.credits.length + message.result.relationships.length} facts)`;
    } else {
      result = expandGeniusSamples(message.recordingId);
    }
    const elapsed = Math.round(performance.now() - started);
    if (elapsed >= 100) console.warn(`[sleeve-notes] Genius ${message.kind} database work: ${elapsed}ms${detail}`);
    process.send?.({ id: message.id, result });
  }).catch(error => {
    process.send?.({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  });
});
