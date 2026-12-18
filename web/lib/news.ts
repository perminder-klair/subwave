// News / "Dispatches" loader for web/content/news. Server-side only, and the
// /news routes render per-request, so this read happens at request time — the
// Docker runner stages copy content/ next to the standalone bundle
// (web/Dockerfile, docker/Dockerfile.aio) so the markdown exists at runtime.
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { load } from 'js-yaml';
import { marked } from 'marked';

export type NewsCategory =
  | 'Release'
  | 'Feature'
  | 'Fix'
  | 'Announcement'
  | 'Spotlight';

export interface NewsMeta {
  slug: string;
  title: string;
  date: string; // ISO yyyy-mm-dd
  category: NewsCategory;
  excerpt: string;
  version?: string;
  author?: string;
  readingMins: number;
}

export interface NewsArticle extends NewsMeta {
  html: string;
}

const NEWS_DIR = path.join(process.cwd(), 'content', 'news');

const newsMatterOptions = {
  engines: {
    yaml: {
      parse(source: string): object {
        const data = load(source) ?? {};
        if (typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('news front matter must be a YAML mapping');
        }
        return data;
      },
    },
  },
};

// Strip an optional leading date prefix (2026-05-20-) so URLs read cleanly.
function fileToSlug(file: string): string {
  return file.replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
}

// js-yaml parses an unquoted `date: 2026-06-01` into a JS Date, whose String()
// form ("Mon Jun 01 2026 …") breaks the newest-first sort (it compares
// day-of-week names) and formatNewsDate. Coerce to a clean UTC date string.
function toIsoDate(value: unknown): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? ''
      : value.toISOString().slice(0, 10);
  }
  return String(value ?? '').trim();
}

function readRaw(): { slug: string; raw: string }[] {
  let files: string[];
  try {
    files = fs.readdirSync(NEWS_DIR);
  } catch {
    return []; // no content dir yet → empty wire, page still renders
  }
  return files
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({
      slug: fileToSlug(f),
      raw: fs.readFileSync(path.join(NEWS_DIR, f), 'utf8'),
    }));
}

function parseMeta(slug: string, raw: string): NewsMeta {
  const { data, content } = matter(raw, newsMatterOptions);
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  return {
    slug: (data.slug as string) || slug,
    title: String(data.title ?? slug),
    date: toIsoDate(data.date),
    category: (data.category as NewsCategory) ?? 'Announcement',
    excerpt: String(data.excerpt ?? ''),
    version: data.version ? String(data.version) : undefined,
    author: data.author ? String(data.author) : undefined,
    readingMins: Math.max(1, Math.ceil(words / 200)),
  };
}

let _cache: NewsMeta[] | null = null;

/** Metadata only, no rendered body. Memoised. */
export function getAllNews(): NewsMeta[] {
  if (_cache) return _cache;
  _cache = readRaw()
    .map(({ slug, raw }) => parseMeta(slug, raw))
    // Newest first; tie-break on slug so same-date ordering is deterministic
    // across machines (readdir order is not guaranteed).
    .sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.slug < b.slug ? -1 : 1));
  return _cache;
}

/** Null if the slug is unknown. */
export function getNewsArticle(slug: string): NewsArticle | null {
  const hit = readRaw().find((r) => r.slug === slug);
  if (!hit) return null;
  const { content } = matter(hit.raw, newsMatterOptions);
  const meta = parseMeta(slug, hit.raw);
  return { ...meta, html: marked.parse(content, { async: false, gfm: true, breaks: false }) };
}

/**
 * The first plain paragraphs of a dispatch's markdown, up to about `maxWords`,
 * for the front page's lead story. Paragraphs only: headings, lists, code,
 * tables, quotes and raw HTML (figures, video) are stepped over, so the
 * opening is running text that sets in columns. Always at least one paragraph.
 */
export function openingMarkdown(content: string, maxWords = 120): string {
  const out: string[] = [];
  let words = 0;
  let inFence = false;
  for (const block of content.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const b = block.trim();
    if (!b) continue;
    const fences = (b.match(/^(```|~~~)/gm) ?? []).length;
    if (inFence || fences > 0) {
      // An odd number of fence lines in a block opens or closes a code block.
      if (fences % 2 === 1) inFence = !inFence;
      continue;
    }
    if (/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||<|!\[|---|\*\*\*|___)/.test(b)) continue;
    // A paragraph that only introduces a list or a code block, both skipped.
    if (b.endsWith(':')) continue;
    const n = b.split(/\s+/).length;
    if (out.length > 0 && words + n > maxWords) break;
    out.push(b);
    words += n;
    if (words >= maxWords) break;
  }
  return out.join('\n\n');
}

/** The lead story's opening, as HTML. Empty if the slug is unknown. */
export function getNewsOpening(slug: string, maxWords = 120): string {
  const hit = readRaw().find((r) => r.slug === slug);
  if (!hit) return '';
  const { content } = matter(hit.raw, newsMatterOptions);
  return marked.parse(openingMarkdown(content, maxWords), { async: false, gfm: true, breaks: false });
}

/**
 * "May 20, 2026". With `weekday`, "Wednesday, May 20, 2026"; with `short`,
 * "May 20". One formatter, in UTC, so every surface dates a dispatch alike.
 */
export function formatNewsDate(iso: string, style: { weekday?: 'long'; short?: boolean } = {}): string {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(
    'en-US',
    style.short
      ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
      : { year: 'numeric', month: 'long', day: 'numeric', weekday: style.weekday, timeZone: 'UTC' },
  );
}
