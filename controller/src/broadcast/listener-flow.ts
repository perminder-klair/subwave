// Listener admission shares the ordinary request path unless a complete,
// currently eligible Flow can be prepared. Preparation never reserves a row.
import * as settings from '../settings.js';
import * as flows from '../music/sub-flow.js';
import * as blocklist from '../music/blocklist.js';
import * as library from '../music/library.js';
import { heldBackFromShow } from '../music/explicit-policy.js';
import { discardFlow, type FlowPlayback } from '../music/sub-flow-playback.js';
import { FlowAdmissionRefused } from './flow-admission-error.js';

export function listenerFlowAck(flow: Pick<FlowPlayback, 'members' | 'label'>, trackId: string) {
  const index = flow.members.findIndex(member => member.id === trackId);
  const member = flow.members[index];
  if (!member || !flow.members[0]) return 'The selected track is queued in a Flow.';
  return `“${member.title}” is queued as track ${index + 1} of “${flow.label}”, starting with “${flow.members[0].title}”.`;
}

export function listenerFlowFor(queue: any, track: any) {
  if (settings.get().picker.flowListenerRequests !== 'flow' || !track?.id
    || queue.current?.flow || queue.upcoming.some((item: any) => item.flow)) return null;
  const flow = flows.list().find(item => item.enabled && item.verification === 'verified'
    && item.orderVerified && item.maintenance?.state !== 'review'
    && item.tracks.some(member => member.id === track.id));
  if (!flow) return null;
  const repeats = queue.requestRepeats(Number(settings.get().requests.repeatCooldownMin ?? 120) / 60);
  const show = settings.resolveActiveShow();
  if (flow.tracks.some(member => blocklist.hitOf(member) || heldBackFromShow(library.get(member.id) ?? member, show)
    || (member.id !== track.id && repeats(member)))) return null;
  return flow;
}

// canCommit must check cancellation and mark the receipt committed before
// returning true. Once queueFlow is called, an uncertain handoff must never
// fall through to a second, single-track enqueue.
export async function enqueueListenerTrack(queue: any, options: any, canCommit: () => Promise<boolean>,
  prepare = flows.preparePlayback) {
  const definition = listenerFlowFor(queue, options.track);
  let prepared: FlowPlayback | null = null;
  if (definition) {
    try { prepared = await prepare(definition.id, definition.revision); }
    catch (error) {
      queue.log('request', `Flow unavailable; using eligible requested track: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!await canCommit()) {
    if (prepared) await discardFlow(prepared);
    return null;
  }
  const attached = queue.attachListenerFlow(options.track.id, options);
  if (attached != null) {
    options.onIntroDropped?.();
    const flow = queue.upcoming.find((item: any) => item.track.id === options.track.id)?.flow;
    options.onListenerFlow?.(flow ? listenerFlowAck(flow, options.track.id) : 'The selected track is queued in a Flow.');
    if (prepared) void discardFlow(prepared).catch(() => {});
    return attached;
  }
  // The cancellation check can itself await a replacement decision.
  const live = prepared ? listenerFlowFor(queue, options.track) : null;
  if (prepared && (!live || live.id !== definition?.id || live.revision !== definition.revision)) {
    void discardFlow(prepared).catch(() => {});
    prepared = null;
  }
  if (!prepared) return queue.push(options);
  try {
    const depth = await queue.queueFlow(prepared, {
      ...options,
      listener: { trackId: options.track.id, requestId: options.requestId,
        requestedBy: options.requestedBy, dedication: options.dedication },
    });
    if (prepared.members[0]?.id !== options.track.id) options.onIntroDropped?.();
    options.onListenerFlow?.(listenerFlowAck(prepared, options.track.id));
    return depth;
  } catch (error) {
    if (error instanceof FlowAdmissionRefused) {
      await discardFlow(prepared);
      return queue.push(options);
    }
    // A failed admission may already have persisted the occurrence. Keep its
    // audio whenever any queue row still owns it.
    if (!queue.current?.flow?.occurrenceId || queue.current.flow.occurrenceId !== prepared.occurrenceId) {
      if (!queue.upcoming.some((item: any) => item.flow?.occurrenceId === prepared!.occurrenceId)) await discardFlow(prepared);
    }
    throw error;
  }
}
