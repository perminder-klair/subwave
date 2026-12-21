// WebRouter backend: the open-source WebRouter command line
// (https://github.com/Nimbleway/webrouter), run as a child process. With no
// key it tries free search services in turn until one answers.
// Keyless by construction: the child gets PATH and nothing else, so neither
// the shared SEARCH_API_KEY slot nor any provider key in the controller's own
// environment (TAVILY_API_KEY, EXA_API_KEY, …) can reach it. The query goes in
// argv after `--`, never through a shell, so a query that starts with a dash
// stays a query.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { config } from '../config.js';
import { cleanSnippet, type SearchResponse, type SearchResult } from './search-snippet.js';

// The same 30 s every HTTP backend gets. WebRouter's own deadline sits under
// it, so a slow chain ends with WebRouter's error rather than a kill.
const TIMEOUT_MS = 30_000;
const WEBROUTER_TIMEOUT_S = 25;
const MAX_OUTPUT_BYTES = 1024 * 1024;

export function webrouterBinary(): string {
  return config.search.webrouterBin;
}

// Ready when the command line is installed where the controller looks.
export function webrouterInstalled(): boolean {
  const bin = webrouterBinary();
  return !!bin && existsSync(bin);
}

// Pure argv builder, exported so flags and order can be pinned without a
// child process. Five results, like every other backend. --no-data-apis keeps
// it on web search. recency maps one to one onto the CLI's --recency.
export function buildWebRouterArgs(query: string, recency?: 'day' | 'week' | 'month'): string[] {
  return [
    'search', '-n', '5', '--no-data-apis', '--timeout', String(WEBROUTER_TIMEOUT_S),
    ...(recency ? ['--recency', recency] : []),
    '--', query,
  ];
}

// The child's whole environment: PATH, so the venv's script can find its
// interpreter. Nothing else is passed through.
export function webrouterEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' };
}

// Pure parser for WebRouter's search JSON (results[] of title / url /
// description / content). Snippets get the shared cleanup, then whitespace is
// collapsed before the 300-char cap. Any shape mismatch yields
// { answer: '', results: [] }.
export function parseWebRouterResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const rec = data as Record<string, unknown>;
  const text = (v: unknown): string => cleanSnippet(v).replace(/\s+/g, ' ').trim();
  const answer = typeof rec.answer === 'string' ? text(rec.answer) : '';
  const results: SearchResult[] = [];
  for (const r of Array.isArray(rec.results) ? rec.results : []) {
    if (!r || typeof r !== 'object') continue;
    const row = r as Record<string, unknown>;
    const title = text(row.title);
    const content = (text(row.description) || text(row.content)).slice(0, 300);
    if (!title || !content) continue;
    results.push({ title, content });
    if (results.length >= 5) break;
  }
  return { answer, results };
}

// On failure WebRouter prints {"error": {"type", "message"}} on stderr and
// exits non-zero. The message is kept short and worded so web-search.ts's
// failure reasons (timeout, rate limit) still read it.
export function webrouterFailure(stderr: string, fallback: string): Error {
  let type = '';
  let message = '';
  try {
    const err = (JSON.parse(stderr) as { error?: { type?: unknown; message?: unknown } })?.error;
    type = typeof err?.type === 'string' ? err.type : '';
    message = typeof err?.message === 'string' ? err.message : '';
  } catch { /* not JSON: use the fallback */ }
  if (/Deadline/i.test(type)) return new Error('WebRouter timed out');
  const detail = (message || fallback || 'search failed').replace(/\s+/g, ' ').trim().slice(0, 200);
  return new Error(`WebRouter ${type ? `${type}: ` : ''}${detail}`);
}

export async function webrouterSearch(
  query: string,
  recency?: 'day' | 'week' | 'month',
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const bin = webrouterBinary();
  if (!webrouterInstalled()) throw new Error(`WebRouter is not installed at ${bin}`);
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(bin, buildWebRouterArgs(query, recency), {
      env: webrouterEnv(),
      timeout: TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      signal,
      windowsHide: true,
    }, (error, out, err) => {
      if (!error) return resolve(String(out));
      if ((error as { name?: string }).name === 'AbortError') return reject(error);
      if ((error as { killed?: boolean }).killed) return reject(new Error('WebRouter timed out'));
      reject(webrouterFailure(String(err), error.message));
    });
  });
  return parseWebRouterResponse(JSON.parse(stdout));
}
