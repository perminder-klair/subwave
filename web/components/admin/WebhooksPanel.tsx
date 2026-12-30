'use client';


import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Controller, useFieldArray } from 'react-hook-form';
import { z } from 'zod';
import { useAdminAuth } from '../../lib/adminAuth';
import { AdminResponseError, adminJson, useAdminMutation } from '../../lib/admin-query';
import { notify, errorMessage } from '../../lib/notify';
import { useZodForm, applyServerFieldErrors, fieldAria } from '@/lib/form';
import {
  webhooksSchema,
  WEBHOOKS_LIMIT,
  type WebhookEvent,
} from '@/lib/schemas.generated';
import { Input } from '../ui/input';
import { Field, FieldLabel, FieldDescription, FieldError } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Card, Btn, Pill, Eyebrow, Toggle } from './ui';
import {
  patchWebhooks,
  useSensitiveWebhooksMutation,
  useWebhooksQuery,
  type WebhooksResponse,
} from './operations-queries';

// The form owns the list; the patch shape the route accepts is wider.
const formSchema = z.object({ webhooks: webhooksSchema });
type FormValues = z.input<typeof formSchema>;
type SavedWebhooks = z.output<typeof formSchema>['webhooks'];
// A row as the FORM sees it: z.input, so `enabled` and `authHeader` are optional
// here (the schema defaults them) though blank() and the server always set both.
type WebhookRow = FormValues['webhooks'][number];

function clientMintId() {
  const b = crypto.getRandomValues(new Uint8Array(3));
  return 'wh_' + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

function blank(events: WebhookEvent[]): WebhookRow & { id: string } {
  return {
    id: clientMintId(),
    url: '',
    events: events.slice(0, 1),
    enabled: true,
    authHeader: '',
  };
}

// Every payload below mirrors what broadcast/webhooks.ts actually POSTs. All
// carry `event`, `t` (ISO timestamp) and `station`; the rest is event-specific.

interface PayloadDoc {
  event: string;
  blurb: string;
  json: string;
}

const PAYLOADS: PayloadDoc[] = [
  {
    event: 'track.play',
    blurb: 'A track started. By default always delivered; enable “Gate track.play on listeners” below to skip when nobody is tuned in (fail-closed on unknown count). `sourceTrackId` is the id in your music backend (Subsonic/Navidrome), so a relay can resolve the exact library item without matching on artist+title — null when the track came through without one. `source` is a different thing: how it got queued — "auto" (the playlist), "ai" (picker agent) or "request". `artist`/`album`/`requestedBy` may be null; `listeners` is included when the gate is on.',
    json: `{
  "event": "track.play",
  "t": "2026-06-02T19:04:12.880Z",
  "title": "Teardrop",
  "artist": "Massive Attack",
  "album": "Mezzanine",
  "sourceTrackId": "4f2c1a9b8e3d",
  "source": "auto",
  "requestedBy": null,
  "listeners": 1,
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'dj.link',
    blurb: 'A between-track auto-DJ link (the light-ducked voice). The chattiest stream, so most relays filter this one out. Fires when the words reach the stream, not when the clip was handed to the mixer.',
    json: `{
  "event": "dj.link",
  "t": "2026-06-02T19:07:55.020Z",
  "text": "That was Massive Attack — staying in the deep end for this next one.",
  "kind": "link",
  "voiceId": "9f3a7c21b408",
  "channel": "intro",
  "durationMs": 6200,
  "airedAt": "2026-06-02T19:07:54.980Z",
  "estimated": false,
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'dj.say',
    blurb: 'A scheduled spoken segment (station ID, hourly time, weather). `kind` is the original announce kind.',
    json: `{
  "event": "dj.say",
  "t": "2026-06-02T20:00:01.300Z",
  "text": "You're locked into SUB/WAVE — eight o'clock.",
  "kind": "hourly-check",
  "voiceId": "1c88de40aa72",
  "channel": "say",
  "durationMs": 4100,
  "airedAt": "2026-06-02T20:00:01.260Z",
  "estimated": false,
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'voice.queued',
    blurb: 'Fired when the station commits to a spoken clip — before the queue wait, the mixer poll and the lead-in, so it lands ahead of the words. For consumers that must PREPARE for speech (hand back from a live call, close a reply gate, start a duck ramp) rather than react once it has started. `estimatedAirInMs` is a forecast, never a measurement, which is what `estimated: true` says here — `voice.start` is the truth, and the same `voiceId` pairs them. The head start is however long the wait happens to be: behind another segment it is many seconds, on an idle chain about a second.',
    json: `{
  "event": "voice.queued",
  "t": "2026-06-02T19:07:53.700Z",
  "voiceId": "9f3a7c21b408",
  "kind": "link",
  "channel": "intro",
  "text": "That was Massive Attack — staying in the deep end for this next one.",
  "durationMs": 6200,
  "estimatedAirInMs": 1300,
  "expectedAirAt": "2026-06-02T19:07:55.000Z",
  "estimated": true,
  "streamBufferSeconds": 22,
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'voice.start',
    blurb: 'The same speech as dj.say/dj.link, but as a window rather than a ping — subscribe to this pair when you need to know exactly WHEN the DJ is talking (ducking a companion app, syncing an overlay, honest timestamps in a chat relay). `airedAt` is the live edge; every listener is `streamBufferSeconds` behind it for their whole connection, so sync to `airedAt + streamBufferSeconds` for what people actually hear. `durationMs` is the clip’s measured length. `estimated: true` means the air time could not be measured (a mixer older than this feature) and the timestamps are omitted rather than guessed. Note `airedAt` is the first word — the ducking starts up to a second earlier, under the silent lead-in the mixer pushes ahead of every clip.',
    json: `{
  "event": "voice.start",
  "t": "2026-06-02T19:07:55.020Z",
  "voiceId": "9f3a7c21b408",
  "kind": "link",
  "channel": "intro",
  "text": "That was Massive Attack — staying in the deep end for this next one.",
  "durationMs": 6200,
  "airedAt": "2026-06-02T19:07:54.980Z",
  "endsAt": "2026-06-02T19:08:01.180Z",
  "estimated": false,
  "streamBufferSeconds": 22,
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'voice.end',
    blurb: 'The close of the window opened by voice.start — same `voiceId`, fired when the clip finishes. Derived from the measured duration, so it needs no second look at the mixer. If the operator stops the line it fires at once, with `cut: true` and the length that aired.',
    json: `{
  "event": "voice.end",
  "t": "2026-06-02T19:08:01.190Z",
  "voiceId": "9f3a7c21b408",
  "kind": "link",
  "channel": "intro",
  "durationMs": 6200,
  "airedAt": "2026-06-02T19:07:54.980Z",
  "endedAt": "2026-06-02T19:08:01.180Z",
  "estimated": false,
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'request.received',
    blurb: 'A listener submitted a request. `text` is their raw ask; the picker resolves it to a track separately. A request made through Alexa also carries `source: "alexa"`.',
    json: `{
  "event": "request.received",
  "t": "2026-06-02T19:10:33.412Z",
  "requestedBy": "ada",
  "text": "something by Aphex Twin please",
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'track.like',
    blurb: 'A song was liked. Fires once per new heart, from a listener (`via: "listener"`) or the operator (`via: "operator"`); a duplicate, an unlike and a refused like send nothing. One song can be hearted again on a later airing or by another listener, so a script that keeps a list must skip repeats (`count` is the song\'s total, not a dedup key). The track fields match track.play (`sourceTrackId` is always the id in your music backend; `artist`/`album` may be null). `count` is the song\'s total likes after this one. Nothing in the payload identifies the listener. Fires whether or not likes mirror to Navidrome.',
    json: `{
  "event": "track.like",
  "t": "2026-06-02T19:06:40.120Z",
  "title": "Teardrop",
  "artist": "Massive Attack",
  "album": "Mezzanine",
  "sourceTrackId": "4f2c1a9b8e3d",
  "via": "listener",
  "count": 3,
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
  {
    event: 'test',
    blurb: 'What the "Send test" button fires. It ignores the event subscriptions so you can sanity-check a fresh hook.',
    json: `{
  "event": "test",
  "t": "2026-06-02T19:00:00.000Z",
  "note": "sub-wave webhook test fire",
  "station": { "id": null, "name": "SUB/WAVE", "url": "https://radio.example.com" }
}`,
  },
];

interface RecipeDoc {
  title: string;
  blurb: ReactNode;
  lang: string;
  code: string;
}

const RECIPES: RecipeDoc[] = [
  {
    title: 'Discord: “now playing” via a Cloudflare Worker',
    blurb: <>Discord expects <code>{'{ content }'}</code>, not sub-wave&apos;s shape, so reshape in a tiny relay. Point a <code>track.play</code> hook at the Worker; it forwards a message to your Discord webhook.</>,
    lang: 'js',
    code: `export default {
  async fetch(req, env) {
    const e = await req.json();
    if (e.event !== 'track.play') return new Response('ok');
    await fetch(env.DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: \`🎵 **\${e.title}** — \${e.artist ?? 'unknown'}\`,
      }),
    });
    return new Response('ok');
  },
};`,
  },
  {
    title: 'Home Assistant: pulse a light on every track',
    blurb: <>HA webhook triggers accept any JSON. Subscribe <code>track.play</code> and set the hook URL to your HA webhook (<code>…/api/webhook/&lt;id&gt;</code>).</>,
    lang: 'yaml',
    code: `# automation
trigger:
  - platform: webhook
    webhook_id: subwave_track
    local_only: false
action:
  - service: light.turn_on
    target: { entity_id: light.studio }
    data: { flash: short }`,
  },
  {
    title: 'Run your own script on every heart',
    blurb: <>A dependency-free Node script. Run it with <code>HOOK_TOKEN=&quot;Bearer &lt;long random text&gt;&quot; node heart-log.js</code>, point a <code>track.like</code> hook at its port, and put the same text in the hook&apos;s Authorization header. It checks the header before it reads the body, logs each heart to a CSV, and marks the line where your own action goes. The same song can be hearted again, so a script that keeps a list should skip repeats.</>,
    lang: 'js',
    code: `const http = require('http');
const fs = require('fs');

// Set HOOK_TOKEN="Bearer <long random text>" and put the same text in the hook's Authorization header.
const TOKEN = process.env.HOOK_TOKEN;
const FILE = process.env.LIKES_CSV || 'hearts.csv';

// A cell that starts with = + - @ tab or CR would run as a formula in a spreadsheet.
const csv = (v) => {
  let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\\-@\\t\\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};

// Checks the header first, reads at most 100 kB, and hands over a JSON object.
function readEvent(req, res, done) {
  if (!TOKEN || req.headers.authorization !== TOKEN) {
    res.writeHead(401, { Connection: 'close' });
    return res.end();
  }
  const chunks = [];
  let size = 0;
  let over = false;
  req.on('data', (c) => {
    if (over) return;
    size += c.length;
    if (size > 1e5) {
      over = true;
      res.writeHead(413, { Connection: 'close' });
      return res.end(() => req.destroy());
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (over) return;
    let e;
    try { e = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    if (!e || typeof e !== 'object') { res.writeHead(400); return res.end(); }
    res.writeHead(200);
    res.end('ok');
    done(e);
  });
}

http.createServer((req, res) => {
  readEvent(req, res, (e) => {
    if (e.event !== 'track.like') return;
    const row = [e.t, e.artist, e.title, e.sourceTrackId, e.via, e.count];
    fs.appendFile(FILE, row.map(csv).join(',') + '\\n', (err) => {
      if (err) console.error('could not write ' + FILE + ': ' + err.message);
    });
    // >>> Your own action goes here: run a command, call an API, flash a light.
  });
}).listen(Number(process.env.PORT) || 8080);`,
  },
  {
    title: 'Keep a playlist of hearted songs in Navidrome',
    blurb: <>A relay that adds each hearted song to a Subsonic playlist (Navidrome is the example) with <code>updatePlaylist</code>. It skips a song already in the playlist (<code>getPlaylist</code> first), since one song can be hearted many times. Make the playlist first and pass its id as <code>PLAYLIST_ID</code>. <code>SUBSONIC_URL</code> must be the same music server address the station uses, because track ids differ between a music router and the server behind it. With several music sources merged, a heart from another source may not land in the playlist; check it there. It uses the same <code>HOOK_TOKEN</code> check as the script above.</>,
    lang: 'js',
    code: `const http = require('http');

// HOOK_TOKEN="Bearer <long random text>", the same text as the hook's Authorization header.
// SUBSONIC_URL is the music server address the station itself uses: track ids differ
// between a music router and the server behind it.
// SUBSONIC_TOKEN = md5(password + SUBSONIC_SALT); the password itself never leaves your shell.
const { HOOK_TOKEN, SUBSONIC_URL, SUBSONIC_USER, SUBSONIC_TOKEN, SUBSONIC_SALT, PLAYLIST_ID } = process.env;
const auth = new URLSearchParams({ u: SUBSONIC_USER, t: SUBSONIC_TOKEN, s: SUBSONIC_SALT, v: '1.16.1', c: 'subwave-hearts', f: 'json' });

async function call(method, params) {
  const url = SUBSONIC_URL + '/rest/' + method + '?' + new URLSearchParams(params) + '&' + auth;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) }); // a stalled call must not block the queue
  const body = (await res.json())['subsonic-response'];
  if (body.status !== 'ok') throw new Error(method + ': ' + (body.error?.message || 'failed'));
  return body;
}

async function addOnce(songId) {
  const { playlist } = await call('getPlaylist', { id: PLAYLIST_ID });
  if ((playlist.entry || []).some((s) => s.id === songId)) return 'already there';
  await call('updatePlaylist', { playlistId: PLAYLIST_ID, songIdToAdd: songId });
  return 'added';
}

let queue = Promise.resolve(); // one at a time, so two quick hearts of one song add it once

// Checks the header first, reads at most 100 kB, and hands over a JSON object.
function readEvent(req, res, done) {
  if (!HOOK_TOKEN || req.headers.authorization !== HOOK_TOKEN) {
    res.writeHead(401, { Connection: 'close' });
    return res.end();
  }
  const chunks = [];
  let size = 0;
  let over = false;
  req.on('data', (c) => {
    if (over) return;
    size += c.length;
    if (size > 1e5) {
      over = true;
      res.writeHead(413, { Connection: 'close' });
      return res.end(() => req.destroy());
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (over) return;
    let e;
    try { e = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    if (!e || typeof e !== 'object') { res.writeHead(400); return res.end(); }
    res.writeHead(200);
    res.end('ok');
    done(e);
  });
}

http.createServer((req, res) => {
  readEvent(req, res, (e) => {
    if (e.event !== 'track.like' || typeof e.sourceTrackId !== 'string') return;
    queue = queue
      .then(() => addOnce(e.sourceTrackId))
      .then((r) => console.log(e.sourceTrackId, r))
      .catch((err) => console.error(err.message));
  });
}).listen(Number(process.env.PORT) || 8081);`,
  },
  {
    title: 'n8n / Pipedream: durable relay with retries',
    blurb: <>sub-wave fires once with no retry queue. When delivery matters, put a workflow in front: add a Webhook node, subscribe the events you need, and branch on the event name.</>,
    lang: 'text',
    code: `Webhook node  →  Switch on {{ $json.event }}
  ├─ track.play        → append row in a sheet / log
  ├─ track.like        → add to a favourites sheet, or post to a chat channel
  ├─ request.received  → notify you in Slack
  └─ dj.say            → ignore`,
  },
];

function Fold({ summary, children, open }: { summary: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="border border-separator-strong bg-bg">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
        <span className="caption">{summary}</span>
      </summary>
      <div className="px-3 pt-1 pb-3">{children}</div>
    </details>
  );
}

function ExamplesSection() {
  return (
    <Card
      title="Payloads & recipes"
      sub="reference: what each event sends, and how to wire it"
    >
      <div className="text-[12px] leading-[1.6] text-muted">
        Every payload is JSON, fire-and-forget, with <code>event</code>, an ISO <code>t</code> timestamp
        and the <code>station</code> that sent it. To tell separate installs apart, match on
        its <code>url</code> (your <code>SITE_URL</code>, or null when unset): the name can be edited,
        and <code>id</code> is null unless one install runs several stations.
        Most targets want a different shape than sub-wave emits, so point hooks at a relay that reshapes
        the body. The examples below do exactly that.
      </div>

      <div className="caption mt-4 mb-1.5">Event payloads</div>
      <div className="grid gap-1.5">
        {PAYLOADS.map((p, i) => (
          <Fold key={p.event} summary={p.event} open={i === 0}>
            <div className="mb-2 text-[11px] leading-[1.6] text-muted">{p.blurb}</div>
            <pre className="term">{p.json}</pre>
          </Fold>
        ))}
      </div>

      <div className="caption mt-4 mb-1.5">Integration recipes</div>
      <div className="grid gap-1.5">
        {RECIPES.map(r => (
          <Fold key={r.title} summary={r.title}>
            <div className="mb-2 text-[11px] leading-[1.6] text-muted">{r.blurb}</div>
            <pre className="term">{r.code}</pre>
          </Fold>
        ))}
      </div>
    </Card>
  );
}

export default function WebhooksPanel() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const webhooksQuery = useWebhooksQuery(adminFetch, hydrated && !needsAuth, 'always');
  const events = webhooksQuery.data?.events ?? null;
  const [trackPlayListenerGated, setTrackPlayListenerGated] = useState(false);
  const [busy, setBusy] = useState(false);

  const form = useZodForm(formSchema, { webhooks: [] });
  // keyName defaults to 'id', which would clobber the webhook's own `id`.
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: 'webhooks',
    keyName: '_rhfKey',
  });
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (
      loaded
      || !webhooksQuery.data
      || webhooksQuery.error
      || webhooksQuery.isFetching
    ) return;
    form.reset({ webhooks: webhooksQuery.data.webhooks });
    setTrackPlayListenerGated(!!webhooksQuery.data.trackPlayListenerGated);
    setLoaded(true);
  }, [
    form,
    loaded,
    webhooksQuery.data,
    webhooksQuery.error,
    webhooksQuery.isFetching,
  ]);

  const saveMutation = useSensitiveWebhooksMutation<SavedWebhooks[number]>(adminFetch);
  const gateMutation = useAdminMutation<Partial<WebhooksResponse>, boolean>({
    adminFetch,
    request: (next, fetcher) => adminJson<Partial<WebhooksResponse>>(fetcher, '/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackPlayListenerGated: next }),
    }),
    onDone: (receipt, _next, client) => {
      patchWebhooks(client, { trackPlayListenerGated: !!receipt.trackPlayListenerGated });
    },
    toastOnError: false,
  });

  const save = form.handleSubmit(async (values) => {
    setBusy(true);
    try {
      const j = await saveMutation.mutateAsync(values.webhooks);
      // Re-seed from the server response so redacted authHeaders come back as
      // the 'set' sentinel rather than the value we just sent.
      form.reset({ webhooks: j.webhooks || [] });
      notify.ok('Webhooks saved.');
    } catch (e) {
      if (e instanceof AdminResponseError) applyServerFieldErrors(form, e.body.fieldErrors);
      notify.err(`Save failed: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  });

  // The gate persists on flip rather than riding the Save button, which an
  // invalid draft row would disable. Leaves `hooks` alone, so edits survive.
  const saveGate = async (next: boolean) => {
    setBusy(true);
    try {
      const j = await gateMutation.mutateAsync(next);
      setTrackPlayListenerGated(!!j.trackPlayListenerGated);
      notify.ok(`track.play listener gate ${j.trackPlayListenerGated ? 'on' : 'off'}.`);
    } catch (e) {
      notify.err(`Save failed: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const fireTest = async (id: string) => {
    try {
      await adminJson(adminFetch, `/webhooks/${id}/test`, { method: 'POST' });
      notify.ok('Test payload sent.');
    } catch (e) {
      notify.err(`Test failed: ${errorMessage(e)}`);
    }
  };

  if (webhooksQuery.error && !loaded) {
    return (
      <div className="grid gap-4">
        <Card title="Webhooks"><ErrorState error={errorMessage(webhooksQuery.error)} /></Card>
      </div>
    );
  }
  if (!loaded || !events) {
    return (
      <div className="grid gap-4">
        <Card title="Webhooks"><SkeletonRows rows={3} /></Card>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <section className="card">
        <div className="border-b border-ink p-4">
          <Eyebrow className="text-vermilion">webhooks</Eyebrow>
          <div className="mt-1.5 text-[22px] font-extrabold tracking-[-0.02em]">
            Pipe station events into other systems.
          </div>
          <div className="mt-1 text-[11px] leading-[1.6] text-muted">
            Each row POSTs a JSON event to <code>url</code> the moment it happens. No retry queue, no buffer.
            Best paired with a relay like a Cloudflare Worker or n8n. See
            <code> controller/src/routes/webhooks.ts </code> for the payload shapes.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 bg-bar p-3.5">
          <span className="caption">{fields.length} hook{fields.length === 1 ? '' : 's'}</span>
          <span className="caption text-vermilion">
            {form.watch('webhooks').filter(h => h.enabled).length} enabled
          </span>
          <span className="ml-auto" />
          <Btn
            sm
            onClick={() => append(blank(events))}
            disabled={fields.length >= WEBHOOKS_LIMIT}
          >Add</Btn>
          <Btn
            sm
            tone="accent"
            onClick={save}
            disabled={!form.formState.isValid || busy}
          >{busy ? 'Saving…' : 'Save'}</Btn>
        </div>
      </section>

      <Card
        title="track.play delivery"
        right={
          <Toggle
            on={trackPlayListenerGated}
            onClick={() => saveGate(!trackPlayListenerGated)}
            disabled={busy}
            ariaLabel="Gate track.play on listener count"
          />
        }
      >
        <div className="text-[12px] leading-[1.6] text-muted">
          Gate <code>track.play</code> on listener count (off by default). When on, hooks only
          receive the event when at least one listener is tuned in — unknown or zero count is
          skipped silently, matching scrobble. The payload includes <code>listeners</code> when
          fired. Applies immediately — no Save needed.
        </div>
      </Card>

      {fields.length === 0 && (
        <Card title="No webhooks yet">
          <EmptyState
            art="jack"
            title="No webhooks yet"
            description="Add one to push now-playing and station events out to other services."
            action={<Btn sm onClick={() => append(blank(events))}>Add webhook</Btn>}
          />
        </Card>
      )}

      {fields.map((f, i) => {
        const row = form.watch(`webhooks.${i}`);
        const rowErrors = form.formState.errors.webhooks?.[i];
        // `enabled` is optional in z.input (schema defaults it true); blank()
        // and the server always set it, so the ?? restates that default.
        const enabled = row.enabled ?? true;
        // Keyed off _rhfKey, not the array index, so removing a row cannot hand
        // its ids to another row.
        const urlAria = fieldAria(`wh-url-${f._rhfKey}`, rowErrors?.url);
        const authAria = fieldAria(`wh-auth-${f._rhfKey}`, rowErrors?.authHeader, {
          hasDescription: true,
        });
        const eventsAria = fieldAria(`wh-events-${f._rhfKey}`, rowErrors?.events);
        const toggleEvent = (ev: WebhookEvent) => {
          const has = row.events.includes(ev);
          form.setValue(
            `webhooks.${i}.events`,
            has ? row.events.filter(e => e !== ev) : [...row.events, ev],
            { shouldValidate: true, shouldDirty: true },
          );
        };
        return (
          <Card
            key={f._rhfKey}
            /* `.card-head` is a non-wrapping flex row, so break inside the title. */
            title={
              row.url
                ? <span className="break-all">{row.url}</span>
                : <span className="text-muted italic">(new webhook)</span>
            }
            right={
              <>
                <Pill tone={enabled ? 'accent' : 'default'} dot={enabled}>
                  {enabled ? 'enabled' : 'disabled'}
                </Pill>
                <Toggle
                  on={enabled}
                  onClick={() => form.setValue(`webhooks.${i}.enabled`, !enabled, { shouldDirty: true })}
                  ariaLabel="Enable webhook"
                />
              </>
            }
          >
            <div className="grid gap-3">
              <Field data-invalid={urlAria.invalid}>
                <FieldLabel className="caption" {...urlAria.labelProps}>URL</FieldLabel>
                <Input
                  {...form.register(`webhooks.${i}.url`)}
                  {...urlAria.controlProps}
                  placeholder="https://discord.com/api/webhooks/…"
                  aria-label="Webhook URL"
                  spellCheck={false}
                />
                <FieldError
                  {...urlAria.errorProps}
                  errors={rowErrors?.url ? [rowErrors.url] : undefined}
                />
              </Field>

              <Field data-invalid={authAria.invalid}>
                <FieldLabel className="caption" {...authAria.labelProps}>
                  Authorization header (optional)
                </FieldLabel>
                {/* Display the stored 'set' sentinel as an empty input. */}
                <Controller
                  control={form.control}
                  name={`webhooks.${i}.authHeader`}
                  render={({ field }) => (
                    <Input
                      {...authAria.controlProps}
                      ref={field.ref}
                      name={field.name}
                      onBlur={field.onBlur}
                      value={field.value === 'set' ? '' : (field.value ?? '')}
                      onChange={e => field.onChange(e.target.value)}
                      placeholder={field.value === 'set' ? '(stored, leave blank to keep)' : 'Bearer …'}
                      aria-label="Authorization header"
                      spellCheck={false}
                      // Opaque secret, so `off` like every other credential box:
                      // at the browser default a password manager treats it as
                      // the site's own login and offers to overwrite it.
                      autoComplete="off"
                    />
                  )}
                />
                <FieldDescription {...authAria.descriptionProps} className="mt-1 text-[10px]">
                  Sent verbatim as the <code>Authorization</code> header. Stored at rest in <code>settings.json</code>.
                </FieldDescription>
                <FieldError
                  {...authAria.errorProps}
                  errors={rowErrors?.authHeader ? [rowErrors.authHeader] : undefined}
                />
              </Field>

              {/* Label the group; each chip exposes its state through aria-pressed. */}
              <Field data-invalid={eventsAria.invalid} {...eventsAria.groupProps}>
                <FieldLabel asChild className="caption" {...eventsAria.labelledByProps}>
                  <span>Events</span>
                </FieldLabel>
                <div className="mt-1 flex flex-wrap gap-2">
                  {events.map(ev => {
                    const on = row.events.includes(ev);
                    return (
                      <Pill
                        key={ev}
                        tone={on ? 'accent' : 'default'}
                        dot={on}
                        onClick={() => toggleEvent(ev)}
                        pressed={on}
                        // Event picker: needs a thumb-sized target on a phone.
                        className="min-h-9 cursor-pointer sm:min-h-0"
                      >
                        {ev}
                      </Pill>
                    );
                  })}
                </div>
                <FieldError
                  {...eventsAria.errorProps}
                  errors={rowErrors?.events ? [rowErrors.events] : undefined}
                />
              </Field>

              <div className="mt-1 flex items-center gap-2">
                <Btn sm tone="accent" onClick={() => fireTest(row.id!)} disabled={!row.url}>
                  Send test
                </Btn>
                <span className="ml-auto" />
                <Btn sm tone="danger" onClick={() => remove(i)}>Remove</Btn>
              </div>
            </div>
          </Card>
        );
      })}

      <ExamplesSection />
    </div>
  );
}
