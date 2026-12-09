import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// No rounded card has a thick coloured stripe on one edge (Reid, 2026-12-09: the "fingernail" card).
const css = await readFile(new URL('../web/style.css', import.meta.url), 'utf8');

test('no rule that rounds its corners, or styles a card or callout, gives a left border of 3px or more', () => {
  const bad = (css.match(/[^{}]+\{[^{}]*\}/g) || []).filter((rule) =>
    (/border-radius:\s*[1-9]/.test(rule) || /card|summary|callout/.test(rule.split('{')[0])) && /border-(left|inline-start)(-width)?:\s*(solid\s+)?[3-9]/.test(rule));
  assert.deepEqual(bad, []);
});
