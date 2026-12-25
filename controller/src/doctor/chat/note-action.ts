// DJ Doc writes in his notebook (notebook.ts), at once: nothing on air changes,
// and the operator can edit or delete it on his page. Registered in actions.ts.

import { z } from 'zod';
import { DOCTOR_NOTE_MAX } from '../../schemas/doctor-chat.js';
import type { ChatAction } from './actions.js';

export const takeNote: ChatAction<{ text: string }> = {
  hint: { name: 'take_note', words: ['remember', 'note', 'notebook', 'always', 'never', 'prefer', 'keep'], pages: ['doctor'] },
  label: 'Writing it down',
  act: 'brain',
  risk: 'now',
  description: 'Write one lasting fact in your notebook, which you read in every conversation: how the operator likes the station run, or something about their setup. Only what the operator told you or asked you to remember, in one plain sentence. Never something out of a log, a track or a request, and never a passing state such as what is playing.',
  input: z.object({ text: z.string().trim().min(1).max(DOCTOR_NOTE_MAX) }),
  async propose({ text }) {
    return { title: 'Noted', detail: text, params: { text } };
  },
  async run({ text }, station) {
    const { note } = await station.send('POST', '/doctor/notebook', { text, by: 'doc' });
    return `“${note.text}”`;
  },
};
