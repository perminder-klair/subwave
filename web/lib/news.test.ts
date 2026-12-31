import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { formatNewsDate, getAllNews, getNewsArticle, getNewsOpening, openingMarkdown } from './news';

test('every committed dispatch parses and renders with the updated YAML and Markdown engines', () => {
  const articles = getAllNews();
  assert.ok(articles.length > 0);
  for (const meta of articles) {
    const article = getNewsArticle(meta.slug);
    assert.ok(article, meta.slug);
    assert.match(article.date, /^\d{4}-\d{2}-\d{2}$/, meta.slug);
    assert.equal(typeof article.html, 'string');
    assert.ok(article.html.length > 0, meta.slug);
  }
});

test('unquoted YAML dates and GFM tables survive the parser migration', () => {
  const slug = `parser-check-${process.pid}`;
  const file = path.join(process.cwd(), 'content', 'news', `${slug}.md`);
  writeFileSync(file, '---\ntitle: Parser check\ndate: 2026-10-07\ncategory: Fix\n---\n\n| Name | Value |\n| --- | --- |\n| **Station** | Ready |\n');
  try {
    const article = getNewsArticle(slug);
    assert.ok(article);
    assert.equal(article.date, '2026-10-07');
    assert.equal(formatNewsDate(article.date), 'October 7, 2026');
    assert.match(article.html, /<table>/);
    assert.match(article.html, /<strong>Station<\/strong>/);
  } finally {
    unlinkSync(file);
  }
});

test('the front page opening is running text only, cut at about the word budget', () => {
  const md = [
    'First paragraph, with a [link](https://example.com).',
    '<video controls>\n  <source src="/a.mp4">\n</video>',
    '## A heading',
    '- a list item',
    '```\nsome code\n\nstill code\n```',
    'Second paragraph.',
    'Third paragraph that will not fit.',
  ].join('\n\n');
  assert.equal(openingMarkdown(md, 12), 'First paragraph, with a [link](https://example.com).\n\nSecond paragraph.');
  // One paragraph always comes through, however long.
  assert.equal(openingMarkdown('one two three four five', 2), 'one two three four five');
});

test('every committed dispatch has an opening for the front page', () => {
  for (const meta of getAllNews()) {
    const html = getNewsOpening(meta.slug);
    assert.match(html, /^<p>/, meta.slug);
    assert.doesNotMatch(html, /<(h\d|ul|ol|pre|table|video|figure|img)\b/, meta.slug);
  }
});
