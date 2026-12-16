import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The asking session's address is an "Open in Rex" link (Reid, 2026-12-16), and only a link to the local rex-focus helper is ever shown.
const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
const src = app.match(/function rexFocusHref\(url\) \{[\s\S]*?\n\}/)[0];
const rexFocusHref = new Function(`${src}; return rexFocusHref;`)();

test('a link to the rex-focus helper is kept, for either laptop and for a block address', () => {
  for (const url of ['http://127.0.0.1:18796/focus?pane=MAESTRO%3Atooling&laptop=duo', 'http://127.0.0.1:18796/focus?pane=review%3Amovefix&laptop=redd',
    'http://127.0.0.1:18796/focus?pane=block%3A01a27cfe-4af3-72a3-8729-6d9c5e871e64&laptop=duo']) {
    assert.equal(rexFocusHref(url), url);
  }
});

test('any other address is refused, so the page never shows a link the server did not mean', () => {
  for (const url of ['', undefined, 'javascript:alert(1)', 'https://example.com/focus?pane=a:b', 'http://127.0.0.1:18797/focus?pane=a:b',
    'http://127.0.0.1:18796/other', 'http://localhost:18796/focus?pane=a:b', 'http://127.0.0.1:18796/focus#x']) {
    assert.equal(rexFocusHref(url), '', String(url));
  }
});

test('the page shows the link in place of the tmux text and keeps the text when there is no link', () => {
  assert.match(app, /link\.textContent = 'Open in Rex'/);
  assert.match(app, /link\.referrerPolicy = 'origin'/);
  assert.match(app, /else if \(session\.askerTmuxWindow\) \{\n  askerChip\.textContent = `tmux: \$\{session\.askerTmuxWindow\}`/);
});
