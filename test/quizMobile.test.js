import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../web/style.css', import.meta.url), 'utf8');

// app.js is a browser module with a top-level fetch, so the test lifts the helper on its own.
const helper = app.match(/function stripFinalPeriod\(text\) \{[\s\S]*?\n\}\n/)?.[0];
assert.ok(helper, 'web/app.js must keep the stripFinalPeriod helper');
const stripFinalPeriod = new Function(`${helper}\nreturn stripFinalPeriod;`)();

// The CSS rules inside the phone block(s) (max-width: 800px), as one string.
const narrowCss = [...css.matchAll(/@media \(max-width: 800px\) \{([\s\S]*?)\n\}\n/g)].map((m) => m[1]).join('\n');
const withoutNarrow = css.replace(/@media \(max-width: 800px\) \{[\s\S]*?\n\}\n/g, '');

test('the reveal does not print a double period after a label that ends in one', () => {
  assert.equal(stripFinalPeriod('both sides.'), 'both sides');
  assert.equal(stripFinalPeriod('both sides'), 'both sides');
  assert.equal(stripFinalPeriod('both sides...  '), 'both sides');
  assert.match(app, /the spec says: \$\{stripFinalPeriod\(correctOption/);
  assert.match(app, /the spec says: \$\{stripFinalPeriod\(entry\.correctLabel/);
});

test('the documents pane is not opened by a quiz answer at 800 px or narrower', () => {
  assert.match(app, /if \(window\.innerWidth > 800\) docPaneOpen = true;/);
});

test('the quiz review is folded on a phone and open on desktop', () => {
  assert.match(app, /className: 'review-fold', open: !narrowScreen\.matches/);
  assert.match(app, /className: 'quiz-score-detail', open: !narrowScreen\.matches/);
  // Desktop CSS hides the summary rows, so the open desktop review reads as before.
  assert.match(withoutNarrow, /\.quiz-score-detail > summary, \.review-fold > summary \{ display: none; \}/);
});

test('the phone block keeps the actions row visible, with 48 px buttons and no copy buttons', () => {
  assert.match(narrowCss, /\.actions \{ position: sticky; bottom: 0;/);
  assert.match(narrowCss, /\.actions button \{ min-height: 48px; \}/);
  assert.match(narrowCss, /#copy-json, \.actions #copy-quiz-summary \{ display: none; \}/);
  assert.match(narrowCss, /\.header-chips \{ display: none; \}/);
  assert.match(narrowCss, /\.rail-mark \{[^}]*width: 44px; height: 44px;/);
  assert.match(narrowCss, /\.question-card > legend \{ float: left; width: 100%;/);
  assert.match(narrowCss, /\.content-row \{[^}]*overflow: visible;/);
});

test('hover tints apply only where the device can hover', () => {
  // The rail's hover expansion is layout, not a tint, and stays as it was.
  const loose = css.split('\n').filter((line) => /:hover/.test(line) && !/\.rail:hover/.test(line) && !line.startsWith('@media (hover: hover)'));
  assert.deepEqual(loose, []);
});

test('the review screen has an optional final thoughts box that is sent with the answers and not re-rendered away', async () => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  // The box sits beside the summary, not inside it, so renderReview (which clears the summary) never wipes what was typed.
  assert.match(html, /<div id="review-summary"><\/div>\s*<label class="final-thoughts" for="final-thoughts">[\s\S]*?<textarea id="final-thoughts"/);
  assert.match(app, /JSON\.stringify\(\{ answers, annotations: buildAnnotationsPayload\(\), \.\.\.finalThoughtsPayload\(\) \}\)/);
  assert.match(app, /\.\.\.finalThoughtsPayload\(\),\n\s+submittedAt/);
});

test('a long row of step marks scrolls so the current step is in view (phone rail)', () => {
  const update = app.match(/function updateRail\(\) \{[\s\S]*?\n\}\n/)?.[0];
  assert.ok(update, 'web/app.js must keep updateRail');
  assert.match(update, /railItems\.scrollWidth > railItems\.clientWidth/);
  assert.match(update, /railItems\.scrollLeft = current\.offsetLeft/);
});

test('a long unbroken string wraps instead of widening the question card past the screen', () => {
  // Seen on an iPhone: a Source line holding a long file path made the card, the buttons and the page wider than the screen.
  assert.match(withoutNarrow, /\.questions-pane, \.documents-pane \{ overflow-wrap: anywhere; \}/);
  assert.match(withoutNarrow, /\.question-card \{[^}]*min-inline-size: 0;/);
  assert.match(withoutNarrow, /\.option > \* \{ min-width: 0; \}/);   // the option's text is a flex item, so it may shrink below its longest word
});

test('a documents pane that has nothing to show stays out of the phone layout', () => {
  // .documents-pane sets display: flex, which beats the hidden attribute; on a phone that left an empty 45vh block under the questions.
  assert.match(narrowCss, /\.documents-pane\[hidden\] \{ display: none; \}/);
});
