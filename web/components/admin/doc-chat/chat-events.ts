// The chat's stream as the browser reads it. Pure.

import type { DoctorChatMessage } from '../../../lib/schemas.generated';

export type ChatStreamEvent =
  | { event: 'start'; data: { chatId: string; title: string; asked: DoctorChatMessage } }
  | { event: 'message'; data: { message: DoctorChatMessage } }
  | { event: 'text'; data: { messageId: string; step: number; append: string } }
  | { event: 'end'; data: Record<string, never> };

/** Takes chunks as they arrive, answers the whole events in them. */
export function chatStreamReader(): (chunk: string) => ChatStreamEvent[] {
  let held = '';
  return (chunk) => {
    held += chunk;
    const frames = held.split('\n\n');
    held = frames.pop() ?? '';
    return frames.flatMap((frame) => {
      const lines = frame.split('\n');
      const event = lines.find((l) => l.startsWith('event: '))?.slice(7);
      const data = lines.find((l) => l.startsWith('data: '))?.slice(6);
      if (!event || !data) return [];
      try { return [{ event, data: JSON.parse(data) } as ChatStreamEvent]; } catch { return []; }
    });
  };
}

/** The answer after one more piece of text. A piece for a part this side does
 *  not have yet is dropped: a whole message follows every structural change. */
export function appendText(message: DoctorChatMessage | null, data: { messageId: string; step: number; append: string }): DoctorChatMessage | null {
  if (!message || message.id !== data.messageId) return message;
  return {
    ...message,
    parts: message.parts.map((p) => (p.type === 'text' && p.step === data.step ? { ...p, text: p.text + data.append } : p)),
  };
}
