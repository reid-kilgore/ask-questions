import assert from 'node:assert/strict';
import test from 'node:test';
import MarkdownIt from 'markdown-it';
import { createFieldMarkdown, renderFieldDescription, renderFieldSource } from '../lib/fieldMarkdown.js';

const md = createFieldMarkdown(MarkdownIt);
const entities = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
// What a browser would read from the rendered HTML as text.
const visible = (html) => html.replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|quot|#39|amp);/g, (e) => entities[e]).trim();

// The reviewer's cases (code review of the form-desc-2 diffs, 2026-12-09): each one changed under the full renderer.
const verbatim = {
  'a copyright sign': 'The fee (c) applies.',
  'a dunder name': 'The module __init__ loads first.',
  'a dunder name in a path': 'Read a/__init__.py before the change.',
  'two hyphens': 'Run it -- then wait.',
  'straight quotes in a command': 'Type "git log --oneline" and press enter.',
  'single stars': 'The *star* stays a star.',
  'a number and a dot': '7. x',
  'a file name': 'Edit README.md first.',
  'a single newline': 'first line\nsecond line',
  'an image': '![x](http://example.com/pixel.png)',
  'a link': 'See [the page](http://example.com/a).',
  'a heading mark': '# 5 pull requests wait',
  'a quote mark': '> not a quote',
  'a rule line': 'above\n---\nbelow',
  'an entity and an escape': 'A &amp; B and 2 \\* 3',
  'raw html': 'Use <b>bold</b> or <script>x</script>.',
  'a table-like line': '| a | b |\n| - | - |',
  'a bullet with a star': '* not a list',
  'a bullet after text with no blank line': 'Dates:\n- one\n- two',
  'a bare address': 'Open www.example.com or http://example.com now.',
};

for (const [name, input] of Object.entries(verbatim)) {
  test(`a description with ${name} reads exactly as written`, () => {
    const { html } = renderFieldDescription(md, input);
    assert.equal(visible(html), input);
    assert.doesNotMatch(html, /<(?:a|img|h\d|blockquote|hr|table|script|b|em)[\s>]/);
  });
}

test('a single newline stays a line break and a blank line starts a paragraph', () => {
  const { html } = renderFieldDescription(md, 'one\ntwo\n\nthree');
  assert.match(html, /<p[^>]*>one<br>\ntwo<\/p>/);
  assert.match(html, /<p[^>]*>three<\/p>/);
});

test('bold with asterisks and inline code are kept', () => {
  const { html } = renderFieldDescription(md, 'Read **this** and `code_with_under`.');
  assert.match(html, /<strong>this<\/strong>/);
  assert.match(html, /<code>code_with_under<\/code>/);
});

test('a bullet list and a numbered list that starts at 1 render when they follow a blank line or start the text', () => {
  const bullets = renderFieldDescription(md, 'Compared:\n\n- the option\n- the note');
  assert.match(bullets.html, /<ul[^>]*>\s*<li[^>]*>the option<\/li>\s*<li[^>]*>the note<\/li>\s*<\/ul>/);
  const numbers = renderFieldDescription(md, '1. first\n2. second');
  assert.match(numbers.html, /<ol[^>]*>\s*<li[^>]*>first<\/li>\s*<li[^>]*>second<\/li>\s*<\/ol>/);
});

test('each block has a comment anchor whose text is the text the reader sees', () => {
  const { html, blockText } = renderFieldDescription(md, 'one\ntwo\n\n- a\n- b');
  assert.match(html, /data-block="0-2"/);
  assert.equal(blockText['0-2'], 'one\ntwo');
  assert.ok(Object.values(blockText).includes('a'), JSON.stringify(blockText));
  assert.ok(Object.values(blockText).includes('b'), JSON.stringify(blockText));
});

test('a source is escaped plain text: nothing in it becomes a link, a tag or a style', () => {
  const input = 'code: a/__init__.py *x* <img src=x onerror=alert(1)> [a](http://x) README.md & "q"';
  const html = renderFieldSource(input);
  assert.doesNotMatch(html, /<|"/);
  assert.equal(visible(html), input);
});
