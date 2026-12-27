// Paste one admin field on stdin; this tool only prints its proposed replacement.
import { prepareHouseRules, prepareShowTopic } from '../src/skills/show-prompt-updates.js';

const [field, id, ...extra] = process.argv.slice(2);
if (extra.length || (field !== 'house' && field !== 'show') || (field === 'house' && id) || (field === 'show' && !id)) {
  throw new Error('Usage: tsx scripts/prepare-show-prompts.ts house | show <show-id> < input.txt');
}
let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += String(chunk);
// A terminal or a text editor commonly adds one terminating line break.
input = input.replace(/\r?\n$/, '');
const updated = field === 'house' ? prepareHouseRules(input) : prepareShowTopic(id, input);
process.stdout.write(`${updated}\n`);
