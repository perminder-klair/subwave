import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import RequestDrawer from './RequestDrawer';

// Classic's request drawer: with requests closed (GET /state, lib/requestsOpen.ts)
// the slip is replaced by the controller's line, so nobody types a request
// that cannot be sent. Open, it is the form as before.

const render = (closedMessage?: string | null) => renderToStaticMarkup(createElement(RequestDrawer, {
  requestText: '', setRequestText: () => {},
  requesterName: '', setRequesterName: () => {},
  isSubmitting: false,
  onSubmit: async () => null,
  onPoll: async () => null,
  nowPlaying: null, context: null,
  closedMessage,
} as never));

test('closed: the line in place of the form', () => {
  const html = render('Requests are closed during Album Night. They reopen when the show ends.');
  assert.match(html, /Line closed/);
  assert.match(html, /Requests are closed during Album Night\. They reopen when the show ends\./);
  assert.doesNotMatch(html, /<textarea/);
});

test('open or unknown: the form, as before', () => {
  for (const html of [render(null), render(undefined)]) {
    assert.match(html, /<textarea/);
    assert.doesNotMatch(html, /Line closed/);
  }
});
