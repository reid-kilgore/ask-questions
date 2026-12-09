import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Every answer's tick box or round button is the same size, however long the answer (Reid, 2026-12-09: a dot in one row, a full box in the next).
const css = await readFile(new URL('../web/style.css', import.meta.url), 'utf8');

test('the answer inputs do not shrink and have one fixed size', () => {
  const rule = (css.match(/[^{}]*\.option > input\[type=radio\][^{]*\{[^}]*\}/) || [''])[0];
  assert.match(rule, /\.option > input\[type=checkbox\]/);
  assert.match(rule, /flex:\s*none/);
  assert.match(rule, /width:\s*18px/);
  assert.match(rule, /height:\s*18px/);
});
