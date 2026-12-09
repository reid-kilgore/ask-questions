import { installBlockAnchors } from './blockAnchor.js';

// A question's `description` is drawn by its own, much smaller Markdown renderer, not the one the message and documents use.
// The reason: a fact is stamped by a reviewer as written and Telegram shows it as written, so the form must show the same text.
// The full renderer changes text ("(c)" becomes a copyright sign, "--" an en dash, __init__ turns bold, README.md becomes a link, a lone
// newline joins two lines, an image loads from the web). This one keeps only what a fact needs:
//   paragraphs; a single newline stays a line break; **bold**; `inline code`;
//   a bullet list ("- ") or a numbered list that starts at "1." when it begins the text or follows a blank line.
// Everything else stays literal text: typographer off, linkify off, no links, images, headings, quotes, tables, rules, code blocks,
// HTML or character entities, no emphasis from single stars or underscores, and no backslash escapes.
// `source` is audit text and is shown as escaped plain text (renderFieldSource), never as Markdown.

export function createFieldMarkdown(MarkdownIt) {
  const md = new MarkdownIt('zero', { html: false, linkify: false, typographer: false, breaks: true });
  md.enable(['list', 'newline', 'backticks', 'emphasis', 'balance_pairs']);

  // A list starts only at the start of the text or after a blank line, and only with "- " or "1. ": a list never interrupts a paragraph,
  // and "7. x" or "* x" stays text. The list rule itself is markdown-it's own.
  const listRule = md.block.ruler.__rules__.find((rule) => rule.name === 'list').fn;
  md.block.ruler.at('list', (state, startLine, endLine, silent) => {
    // A marker less indented than the current list item's text is that list's next item (markdown-it asks the list rule, silently, whether a
    // line ends the item above it); any other silent question is "may a list interrupt this paragraph?", and the answer is no.
    const nextItem = state.blkIndent > 0 && state.sCount[startLine] < state.blkIndent;
    if (!nextItem && (silent || (startLine > 0 && !state.isEmpty(startLine - 1)))) return false;
    const from = state.bMarks[startLine] + state.tShift[startLine];
    const line = state.src.slice(from, state.eMarks[startLine]);
    if (!(nextItem ? /^(?:- |\d+\. )/ : /^(?:- |1\. )/).test(line)) return false;
    return listRule(state, startLine, endLine, silent);
  }, { alt: ['paragraph', 'reference', 'blockquote'] });  // the same terminators as markdown-it's own list rule

  // Only ** is bold. A single star, an underscore pair and a double underscore go back to the characters the author typed.
  md.core.ruler.after('inline', 'field-literal-markers', (state) => {
    for (const token of state.tokens) {
      if (token.type !== 'inline') continue;
      for (const child of token.children) {
        const literal = (child.type === 'em_open' || child.type === 'em_close' || ((child.type === 'strong_open' || child.type === 'strong_close') && child.markup !== '**'));
        if (!literal) continue;
        child.type = 'text';
        child.content = child.markup;
        child.tag = '';
        child.nesting = 0;
      }
    }
  });

  installBlockAnchors(md);
  return md;
}

export function renderFieldDescription(md, source) {
  const env = {};
  const tokens = md.parse(source, env);
  return { html: md.renderer.render(tokens, md.options, env), blockText: env.blockText };
}

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function renderFieldSource(source) {
  return String(source).replace(/[&<>"']/g, (character) => escapes[character]);
}
