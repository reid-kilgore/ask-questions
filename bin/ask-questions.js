#!/usr/bin/env node
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import MarkdownIt from 'markdown-it';
import { ContractError, FEATURES, parseArguments, resolveDocumentPath, validateAnnotations, validateAnswers, validateFinalThoughts, validatePayload } from '../lib/contract.js';
import { installBlockAnchors } from '../lib/blockAnchor.js';
import { createFieldMarkdown, renderFieldDescription, renderFieldSource } from '../lib/fieldMarkdown.js';
import { createImageRegistry, installDiagramFences, localizeImages } from '../lib/pictures.js';
import { readPresence, refusalMessage } from '../lib/presence.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const criticmarkupPath = resolve(root, 'node_modules/criticmarkup/src/index.js');
const markdown = new MarkdownIt({ html: false, linkify: true, typographer: true });
const defaultLinkOpen = markdown.renderer.rules.link_open ?? ((tokens, index, options, _environment, self) => self.renderToken(tokens, index, options));
installBlockAnchors(markdown);
installDiagramFences(markdown);
const fieldMarkdown = createFieldMarkdown(MarkdownIt);

function isSafeMarkdownLink(href) {
  try {
    const parsed = new URL(href, 'http://localhost');
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

markdown.renderer.rules.link_open = (tokens, index, options, environment, self) => {
  const token = tokens[index];
  const href = token.attrGet('href');
  if (!href || !isSafeMarkdownLink(href)) token.attrSet('href', '#');
  else if (/^(?:https?:)?\/\//i.test(href)) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
  }
  return defaultLinkOpen(tokens, index, options, environment, self);
};

export const HELP = `ask-questions — show a local blocking question form and return JSON

Usage:
  ask-questions --json '{"version":1,"questions":[...]}' [--no-open] [--ding|--no-ding] [--tailnet]
  ask-questions --file request.json [--no-open] [--ding|--no-ding] [--tailnet]
  printf '%s' '{"version":1,"questions":[...]}' | ask-questions [--no-open] [--ding|--no-ding] [--tailnet]
  ask-questions --recent [COUNT]
  ask-questions --open
  ask-questions --close FORM_ID
  ask-questions --show ANSWERS_ID
  ask-questions --presence

Local installation for this proof of concept:
  npm install
  npm link
  Use npm link as the primary installation method. It makes this checkout a laptop-local
  PATH utility. It does not publish a package.
  npm install needs a sibling checkout at ../criticmarkup (relative to this repository) --
  a small zero-dependency library this project also uses, cloned separately because it is
  not a published package either. Clone both repositories side by side before npm install.

Input modes:
  --json JSON       Read an inline JSON payload.
  --file PATH       Read a JSON payload from PATH.
  stdin             When neither --json nor --file is given, read JSON from standard input.
  --json and --file are mutually exclusive. --help does not read input.

Options:
  --no-open          Do not open a browser automatically.
  --ding             Keep the ready sound enabled.
  --no-ding          Do not play the ready sound.
  The ready sound is enabled by default. When both sound options occur, the last option wins.
  --tailnet          Bind the server to this machine's Tailscale IPv4 address (from
                     tailscale ip -4) instead of 127.0.0.1, and print a URL that works
                     from another device on the same tailnet. Falls back to 127.0.0.1 with
                     a warning on stderr when tailscale ip -4 is unavailable or fails. The
                     server never binds 0.0.0.0; without --tailnet it binds 127.0.0.1 as before.
  --open             Do not open a form. Print, as a JSON array, every form that is still waiting
                     for an answer: {id,title,url,startedAt,pid,askerPath,state}. A form writes
                     ~/.ask-questions/pending/<id>.json when its URL is ready and removes it on
                     submit or cancel. An entry whose process has died is listed once with
                     state "abandoned" and its file is deleted. Cannot be combined with
                     --json, --file, --recent or --show.
  --close FORM_ID    Do not open a form. Close the waiting form whose id is FORM_ID (an id from
                     --open): sends SIGTERM to its recorded pid, which cancels the form and shuts
                     its server down (SIGKILL after 3 seconds if it lingers), then removes its
                     pending file. Prints {"closed":"<id>","pid":N} and exits 0. A record whose
                     process is gone, or whose pid now belongs to some other program, is refused
                     with exit 1 and its stale file is removed. Cannot be combined with --open,
                     --json, --file, --recent or --show.
  --presence         Do not open a form. Print the recorded presence state as JSON
                     {state,reason,record}. Presence is set with tg presence away|present
                     (~/.maestro/presence.json, or $MAESTRO_PRESENCE_FILE). While it reads
                     away, launching a form is refused (exit 1): the message gives the presence
                     note and the tg ask command to use instead. An away record past its expiry
                     reads as present. Cannot be combined with --open, --close, --recent, --show,
                     --json or --file. Sessions: when Reid says he is leaving or commuting, run
                     tg presence away --note "<his words>"; when he says he is back, run
                     tg presence present. Do not use --ignore-presence yourself unless Reid
                     is typing to you right now. tg ask takes the same payload but rejects
                     "quiz" questions.
  --ignore-presence  Launch the form even while presence reads away. Use when Reid is at the
                     desk and the record is stale.
  --recent [COUNT]   Do not open a form. Print the COUNT most recent saved answer files
                     (newest first) as a single JSON array to stdout, and exit 0. COUNT
                     defaults to 10. Cannot be combined with --json, --file, or --show.
  --show ANSWERS_ID  Do not open a form. Print the one saved answer file whose id or
                     filename matches ANSWERS_ID to stdout, and exit 0 (or 1 if no saved
                     answers match). Cannot be combined with --json, --file, or --recent.

Question-writing guidance:
  Write questions in simple technical English. Put the question alone in "prompt": one short
  sentence, shown as the bold heading, plain text. Put background in the question's "description"
  (shown under the prompt in normal weight), the evidence trail (ids, file names,
  timestamps) in "source" (shown small in a closed fold), the choices in option labels, and long
  reference material in a supporting Markdown document.
  You can batch several related questions in one payload. A payload with one question is also valid.
  Single and multiple-choice questions show an Other free-text option by default. There is no need
  to ask for it. Set "allowOther": false on a question to turn it off.

Payload schema (version must be 1):
  {
    "version": 1,
    "title": "optional non-empty string",
    "message": "optional non-empty Markdown string",
    "questions": [
      {
        "id": "unique non-empty string",
        "prompt": "non-empty string",              // plain text, the bold heading: the question alone, one short sentence
        "description": "optional string",           // background shown under the prompt in normal weight, exactly as written: paragraphs, **bold**, inline code, "- " lists after a blank line. Commentable.
        "source": "optional string",                // audit trail (ids, files, dates), plain text, shown small inside a closed fold labelled Source
        "type": "single" | "multiple" | "text" | "quiz",
        "required": true | false,                 // optional, defaults to false
        "options": [{                              // required for single, multiple, and quiz
          "value": "unique non-empty string",
          "label": "non-empty string",
          "description": "optional string",
          "whyWrong": "string"                     // quiz only; REQUIRED on every option that is not the answer: why this choice is wrong compared with the right one. Forbidden on the answer option. This is what makes the quiz teach.
        }],
        "allowOther": true | false,                // optional; single/multiple only; defaults to true. Set false to turn Other off. Invalid on quiz.
        "placeholder": "optional string",         // optional; text and Other inputs
        "answer": "option value",                 // quiz only; required; must equal one of this question's option values
        "why": "optional string",                 // quiz only; shown after the person answers (why the answer is right). A wrong pick also sees that option's whyWrong first
        "cite": "optional string",                // quiz only; shown after the person answers, as the spec sentence the answer rests on
        "allowDisagree": true | false             // quiz only; optional, defaults to true; shows an "I disagree with the spec here" toggle
      }
    ],
    "documents": [{                                // optional
      "id": "unique non-empty string",
      "title": "non-empty string",
      "markdown": "Markdown text"                 // exactly one of markdown or path
      // OR: "path": "relative/path/to/file.md"
    }]
  }

Feature flags (a caller that must work with older installs probes this help text for them):
  ${FEATURES.join(' ')}
  An ask-questions without these flags accepts a payload that carries "description" or "source"
  but does not show them, so a caller must not rely on them without the flags.

Document rules:
  Document ids are unique non-empty strings. Document titles are non-empty strings. Each document
  has exactly one of markdown or path. Document paths are relative to the payload file directory
  for --file, and to the current directory for --json or stdin. Lexical and symbolic-link checks
  keep paths in that base directory. Files are read into memory before the server starts; the
  server never serves arbitrary files. The message and documents accept Markdown; a question's
  description accepts only paragraphs, **bold**, inline code and lists and shows everything else as typed,
  and its source is plain text. Markdown raw
  HTML is disabled. Unsafe link schemes are neutralized.

Pictures (expected when the question is about a design choice, a flow, or a re-taught quiz miss):
  Show the picture in the message or in a document; a diagram beats a paragraph of description.
  Three forms work in the message and in documents:
    Mermaid diagram   a fenced block tagged mermaid, drawn as a diagram in the page:
                        \`\`\`mermaid
                        flowchart LR
                          Client --> API --> DB
                        \`\`\`
                      The mermaid library loads from a pinned CDN URL, so the page needs internet
                      access. If it fails to load, the source shows as a code block.
    Inline SVG        a fenced block tagged svg, drawn as an image after sanitising (scripts, event
                      handlers, foreignObject, style, and external references are removed):
                        \`\`\`svg
                        <svg viewBox="0 0 40 20"><rect width="40" height="20" fill="#cde"/></svg>
                        \`\`\`
    Image file        ![alt text](diagrams/flow.png)
                      The path is relative to the payload file directory for --file, and to the
                      current directory for --json or stdin, like document paths. Only png, jpg,
                      jpeg, gif, webp and svg files are served, only the ones the payload
                      references, and only from inside that directory. A missing file, a path
                      that leaves the directory (.. or a symbolic link out), or another file type
                      stops the launch with an error.
  Option descriptions, prompts, and a question's description and source are plain text, so put pictures
  in the message or a document.

Launching from an agent:
  Run the command in the foreground of a harness background task (for example Bash with
  run_in_background: true). It blocks until Submit or Cancel, then exits and prints the result
  (answersFile and submittedAt on submit), so the harness notifies the session with no polling.
  Never launch it as a detached shell job such as ( ask-questions ... & ): nothing notifies the
  session when the form is submitted. Close a form with ask-questions --close FORM_ID.

Lifecycle and output:
  A private server binds to 127.0.0.1 on a selected port. Its random session-token URL and
  logs are written to stderr. Only one browser session can submit or cancel. The command
  blocks until it receives Submit, Cancel, or Ctrl-C. A human can take hours to answer.
  There is no built-in answer timeout.
  The command remains blocked until Submit, Cancel, or an interruption.
  Calling agents must disable their execution timeout or set it to several hours.
  Normal waiting is not a failure. After HTTP 200, the page shows a clear
  submitted or cancelled state and tries to close its tab. stdout contains exactly one JSON value:
  submitted: {"version":1,"status":"submitted","askerPath":"/absolute/path","answers":{"question-id":{"value":"...","notes":"..."}},"annotations":{...},"finalThoughts":"optional, only when typed","submittedAt":"ISO-8601","answersId":"...","answersFile":"/absolute/path/to/saved/answers.json"}
  cancelled: {"version":1,"status":"cancelled","askerPath":"/absolute/path","answers":{},"annotations":{}}
  Multiple-choice values are arrays of strings. Single-choice and text values are normal
  values (a single optional choice can be null). Submitted answers are keyed by question id and
  contain value and notes only. Every submitted answer must include a notes string. The Notes
  field in the user interface is optional and sends an empty string when blank.
  finalThoughts: the last screen before Submit has an optional "Final thoughts" box for anything
  that does not belong to one question. The result carries it as a top-level string, beside
  answers, only when the person typed something (trimmed, at most 10000 characters); when it is
  absent there was nothing to say. It never changes the shape of answers or annotations.
  Quiz questions are the one exception: their answer entry is
  {"value":"...","notes":"...","correct":true|false,"answer":"...","disagree":true|false} --
  value is the chosen option's value (or null), correct compares it to the question's own
  answer, answer echoes the question's answer so the caller does not need to re-read the
  original payload, and disagree reports whether the person flagged the spec's answer as
  wrong (their disagree note is carried in notes). When the payload has at least one quiz
  question, the submitted result also carries a top-level score field:
  "score":{"right":N,"wrong":N,"disagree":N,"total":N} -- right/wrong partition all quiz
  questions on correct, disagree counts quiz answers with disagree:true regardless of
  correctness, and total is the number of quiz questions in the payload. A payload with no
  quiz questions never gets a score field.
  askerPath is always derived from the command current working directory. Payload JSON cannot set or override askerPath.
  The page shows it as Asked from. When the command starts in tmux, it also
  makes a best-effort, short lookup of the current tmux window name. If found, askerTmuxWindow is
  shown near Asked from and included as an optional top-level result field.

Durable answers:
  On submit, before printing the result to stdout, the command itself writes the full submitted
  result to its own file under ~/.ask-questions/answers/, named
  <submittedAt-with-colons-and-dots-replaced-by-dashes>-<answersId>.json, where answersId is a
  short random hex id generated for that submission. The write is atomic: the file is written to a
  temporary name in the same directory first, then renamed into place, so a reader never observes a
  partially written file. The submitted result's top-level answersId and answersFile (the file's
  absolute path) fields are both in the file and in the stdout JSON, and the path is also printed as
  a line on stderr. No caller redirect is required to keep the answers: even if a caller's own
  stdout capture fails, the file on disk still has them. Cancelled sessions are not saved -- only a
  submitted result is written. Use --recent or --show (above) to read saved answers back later, from
  any working directory or any caller.

Annotations:
  The person answering can comment directly on the text they are reading -- not only answer the
  questions. Three surfaces are annotatable: supporting documents, the introductory message, and
  question prompts together with their option descriptions and a question's description. Anchoring is block level: a paragraph,
  heading, list item, or code block is the smallest unit that can be marked up, not an arbitrary
  character range within one. A comment always has both a highlight and text explaining it; there
  is no highlight-only action. Annotating is always optional and never blocks Submit.
  To comment, select text and press Cmd+E (Ctrl+E off macOS) -- the browser's own "search using
  selection" binding for that key is suppressed on this page so it can be reused. With no
  selection, the same shortcut on a focused block, prompt, or option description comments on the
  whole thing; that is also the keyboard path, since these elements are not text inputs a keyboard
  user could start a selection inside. A quiet on-screen reminder of this appears on the page.
  Cmd/Ctrl+Enter in the popup saves the comment and Escape cancels; both take precedence over the
  same shortcuts used elsewhere in the form while the comment field has focus, and Cmd/Ctrl+E
  itself does nothing while typing in the comment field or an ordinary answer field. Clicking an
  existing mark reopens the same popup, pre-filled, to edit it; Delete/Backspace removes it while
  a mark has keyboard focus. A Comments button, top right of the main pane, opens a panel listing
  every comment made so far, with its own count, where a comment can be jumped to, edited, or
  removed, wherever in the form it lives.
  annotations is always present in the result, alongside answers, and defaults to {} when nothing
  was marked up or the request was cancelled. It never changes the shape of answers.
  Every leaf value is the block's, prompt's, or option description's own plain text with
  CriticMarkup ({==highlight==}{>>comment<<}) markers spliced in around each annotated range, so a
  comment always arrives together with the exact text it applies to:
  {"message":{"2-3":"a rewritten sentence would be {==clearer==}{>>say why<<}"},
   "documents":{"doc-id":{"0-1":"{==the risky part==}{>>needs a runbook link<<}"}},
   "questions":{"question-id":{"prompt":"{==which..?==}{>>ambiguous<<}"}}}
  message and documents keys are the source Markdown line range the annotated block came from
  (e.g. "2-3"); this is the caller's own document, so that range is directly usable against it.
  question/option keys are the question id and option value, since prompts and option descriptions
  never pass through a Markdown renderer and have no line range. A question's description is
  drawn in blocks (paragraphs, list items), so a comment on it arrives as "description":{"<block key>":"..."} under the question,
  with the block key as for the message. The source fold is not commentable.
  The server, not the browser, is the authority on each block's plain text: a submitted annotation
  is rejected (the same 400 a malformed answer gets) unless stripping its CriticMarkup markers
  reproduces that text exactly.

Clipboard recovery:
  The final review screen has Copy as JSON. It copies the submitted-result JSON that the command
  would print, including any annotations, without submitting or sending a network request. It can
  help when a calling agent timed out, as long as the already-loaded page remains open.
  It is not persistence or session recovery: it does not save answers, restart a stopped command,
  or restore a closed page.

Exit codes:
  0 submitted; 2 cancelled or interrupted with Ctrl-C; 1 invalid input or server error.

Browser behavior:
  The command opens the URL with macOS open, xdg-open, or Windows start when available.
  --no-open prevents that action for automation; the URL is still printed to stderr.
  When the opener cannot start, or when it exits with a non-zero code or a signal, the command
  writes one warning to stderr and keeps waiting. Open the URL manually in that case.
  Inside tmux the warning adds a hint: a tmux server that has run for a long time can stay
  attached to a graphical session that no longer exists, which makes every browser launch fail.
  Restarting the tmux server from a terminal window repairs it.
  When stderr is a terminal, the session URL is also written as an OSC 8 hyperlink, so a
  terminal that supports hyperlinks can open it directly. The terminal, not this command,
  opens the page, so this route still works when the opener fails. A redirected or piped
  stderr receives the plain URL with no escape sequences.
  The ready sound is enabled by default. It plays after the page is ready, works with --no-open,
  and never writes sound data or status to stdout. Use --no-ding to disable it.

Examples:
  # Read a multi-question request file.
  ask-questions --file examples/request.json

  # Send an inline batch with text and single-choice questions.
  ask-questions --json '{"version":1,"message":"## Context\\n\\nInclude **relevant details** here.","questions":[{"id":"summary","prompt":"What is the main concern?","type":"text"},{"id":"priority","prompt":"What priority should this have?","type":"single","options":[{"value":"high","label":"High"},{"value":"normal","label":"Normal"}]}]}'

  # Inline Markdown document: the document text is in the related-question batch.
  ask-questions --json '{"version":1,"questions":[{"id":"decision","prompt":"Should we ship this release?","type":"single","required":true,"options":[{"value":"ship","label":"Ship"},{"value":"hold","label":"Hold"}]},{"id":"reason","prompt":"What should the release note say?","type":"text"}],"documents":[{"id":"context","title":"Release context","markdown":"## Context\\n\\nThe tests passed."}]}'

  # Relative-path Markdown document: run this from the project directory. The path base is the current directory.
  ask-questions --json '{"version":1,"questions":[{"id":"read","prompt":"Did you read the release notes?","type":"single","required":true,"options":[{"value":"yes","label":"Yes"},{"value":"no","label":"No"}]},{"id":"risks","prompt":"Which risks need attention?","type":"multiple","options":[{"value":"support","label":"Support"},{"value":"rollback","label":"Rollback"}]}],"documents":[{"id":"release-notes","title":"Release notes","path":"examples/release-notes.md"}]}'

  # Send a related-question batch through standard input without opening a browser.
  printf '%s' '{"version":1,"questions":[{"id":"note","prompt":"What should the agent know?","type":"text"},{"id":"ready","prompt":"Is the work ready to continue?","type":"single","options":[{"value":"yes","label":"Yes"},{"value":"no","label":"No"}]}]}' | ask-questions --no-open

  # Disable the default ready sound.
  ask-questions --file examples/request.json --no-ding

  # Capture only the submitted JSON. The session URL remains on stderr.
  result="$(ask-questions --file examples/request.json --no-open)"
  printf '%s\\n' "$result"

  # Serve on this machine's Tailscale address so a session on the other laptop can open it.
  ask-questions --file examples/request.json --tailnet --no-open

  # Read back the 5 most recently saved answer files.
  ask-questions --recent 5

  # Read back one saved answer file by its answersId.
  ask-questions --show 3f9a0c1b2d4e
`;

function reportError(error) {
  process.stderr.write(`ask-questions: ${error.message}\n`);
  for (const item of error.issues ?? []) process.stderr.write(`  ${item.location}: ${item.message}\n`);
}

async function readPayload(args) {
  let source;
  let baseDirectory = process.cwd();
  if (args.json !== undefined) source = args.json;
  else if (args.file !== undefined) {
    const filePath = resolve(process.cwd(), args.file);
    source = await readFile(filePath, 'utf8');
    baseDirectory = dirname(filePath);
  } else {
    source = await new Promise((resolveInput, rejectInput) => {
      let value = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => { value += chunk; });
      process.stdin.on('end', () => resolveInput(value));
      process.stdin.on('error', rejectInput);
    });
  }
  let payload;
  try { payload = JSON.parse(source); } catch { throw new ContractError('Input is not valid JSON.'); }
  validatePayload(payload);
  // `env.blockText` (populated by installBlockAnchors) is this block's own
  // plain text — the single authority the browser's annotation offsets and
  // the server's later validation both anchor to. It travels to the page
  // alongside `html` so the browser never has to reconstruct it itself.
  // Local images (![alt](relative/path.png)) are resolved against baseDirectory, checked, and
  // recorded in `images`; the server serves only what is recorded there.
  const images = createImageRegistry();
  const renderMarkdown = async (source) => {
    const env = {};
    const tokens = markdown.parse(source, env);
    await localizeImages(tokens, baseDirectory, images);
    const html = markdown.renderer.render(tokens, markdown.options, env);
    return { html, blockText: env.blockText };
  };
  const documents = await Promise.all((payload.documents ?? []).map(async (document) => {
    if (document.markdown !== undefined) return { id: document.id, title: document.title, ...(document.optIn ? { optIn: true } : {}), ...(await renderMarkdown(document.markdown)) };
    const documentPath = await resolveDocumentPath(baseDirectory, document.path);
    let sourceMarkdown;
    try { sourceMarkdown = await readFile(documentPath, 'utf8'); } catch (error) { throw new ContractError(`Cannot read document ${document.path}: ${error.message}`); }
    return { id: document.id, title: document.title, ...(document.optIn ? { optIn: true } : {}), ...(await renderMarkdown(sourceMarkdown)) };
  }));
  const message = payload.message ? await renderMarkdown(payload.message) : undefined;
  // A question's description is drawn by a small renderer of its own (lib/fieldMarkdown.js) so it reads exactly as written; the source is
  // escaped plain text. Only the description is annotatable (its block text becomes an anchor); the source is audit text.
  // A question without either field is sent to the page exactly as the caller wrote it.
  const descriptionAnchors = new Map();
  const pageQuestions = await Promise.all(payload.questions.map(async (question) => {
    if (question.description === undefined && question.source === undefined) return question;
    const view = { ...question };
    if (question.description !== undefined) {
      const rendered = renderFieldDescription(fieldMarkdown, question.description);
      view.descriptionHtml = rendered.html;
      view.descriptionBlockText = rendered.blockText;
      descriptionAnchors.set(question.id, rendered.blockText);
    }
    if (question.source !== undefined) view.sourceHtml = renderFieldSource(question.source);
    return view;
  }));
  const anchors = {
    message: message?.blockText ?? null,
    documents: Object.fromEntries(documents.map((document) => [document.id, document.blockText])),
    questions: Object.fromEntries(descriptionAnchors),
  };
  return { payload, pageQuestions, documents, messageHtml: message?.html, messageBlockText: message?.blockText, anchors, images };
}

function send(response, status, contentType, body) {
  response.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  response.end(body);
}

async function requestBody(request) {
  let data = '';
  for await (const chunk of request) {
    data += chunk;
    if (data.length > 1_000_000) throw new ContractError('Request body is too large.');
  }
  try { return JSON.parse(data); } catch { throw new ContractError('Request body is not valid JSON.'); }
}

async function staticFile(name) {
  return readFile(resolve(root, 'web', name));
}

export function openBrowser(url, { platform = process.platform, env = process.env, spawnFn = spawn, write = (text) => process.stderr.write(text) } = {}) {
  const command = platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const failed = (reason) => {
    write(`ask-questions: Could not open a browser automatically (${reason}). Open the URL above.\n`);
    if (env.TMUX) {
      write('ask-questions: This command is running inside tmux. A tmux server that has run for a long time can stay attached to a graphical session that no longer exists. Every browser launch from it then fails. Restart the tmux server from a terminal window to repair this.\n');
    }
  };
  const child = spawnFn(command[0], command[1], { detached: true, stdio: 'ignore' });
  let reported = false;
  const reportOnce = (reason) => { if (!reported) { reported = true; failed(reason); } };
  child.on('error', (error) => reportOnce(error.message));
  child.on('exit', (code, signal) => {
    if (signal) reportOnce(`${command[0]} stopped with signal ${signal}`);
    else if (code !== 0) reportOnce(`${command[0]} exited with code ${code}`);
  });
  child.unref();
  return child;
}

function playReadySound() {
  if (process.platform !== 'darwin') {
    process.stderr.write('\x07');
    return;
  }
  try {
    const child = spawn('/usr/bin/afplay', ['/System/Library/Sounds/Glass.aiff'], { detached: true, stdio: 'ignore' });
    child.once('error', () => process.stderr.write('\x07'));
    child.unref();
  } catch {
    process.stderr.write('\x07');
  }
}

export function lookupTmuxWindow({ env = process.env, execFileFn = execFile } = {}) {
  const pane = env.TMUX_PANE;
  if (!pane) return Promise.resolve(undefined);
  return new Promise((resolveWindow) => {
    try {
      execFileFn('tmux', ['display-message', '-p', '-t', pane, '#W'], { timeout: 250 }, (error, stdout) => {
        const windowName = error ? '' : String(stdout).trim();
        resolveWindow(windowName || undefined);
      });
    } catch {
      resolveWindow(undefined);
    }
  });
}

// OSC 8 turns the session URL into a terminal hyperlink. tmux 3.4 and later forward it
// without passthrough. A redirected stderr gets plain text so captured logs stay clean.
const hyperlinkStart = '\u001b]8;;';
const hyperlinkEnd = '\u001b\\';

export function sessionUrlMessage(url, { isTty = process.stderr.isTTY } = {}) {
  if (!isTty) return `ask-questions: ${url}\n`;
  return `ask-questions: ${hyperlinkStart}${url}${hyperlinkEnd}${url}${hyperlinkStart}${hyperlinkEnd}\n`;
}

function askerMetadata(askerPath, askerTmuxWindow) {
  return { askerPath, ...(askerTmuxWindow ? { askerTmuxWindow } : {}) };
}

// Durable answers live under ~/.ask-questions/answers/, one file per submitted result, so a
// caller's own stdout redirect is never the only copy. os.homedir() honors $HOME, which lets
// tests point this at a throwaway directory instead of the real one.
export function answersDirectory() {
  return resolve(homedir(), '.ask-questions', 'answers');
}

function answerIdFromFilename(filename) {
  const stem = filename.slice(0, -'.json'.length);
  return stem.slice(stem.lastIndexOf('-') + 1);
}

// Atomic: write to a temp name in the same directory, then rename into place, so a concurrent
// reader (--recent, --show, or a person poking around) never sees a partially written file.
export async function saveAnswers(result) {
  const directory = answersDirectory();
  await mkdir(directory, { recursive: true });
  const id = randomBytes(6).toString('hex');
  const stamp = result.submittedAt.replace(/[:.]/g, '-');
  const filePath = resolve(directory, `${stamp}-${id}.json`);
  const tempPath = `${filePath}.tmp-${process.pid}`;
  const record = { ...result, answersId: id, answersFile: filePath };
  await writeFile(tempPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  await rename(tempPath, filePath);
  return record;
}

async function listAnswerFilenames() {
  let entries;
  try {
    entries = await readdir(answersDirectory());
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  // Filenames sort lexically in submission order because the timestamp prefix is ISO-8601-like.
  return entries.filter((name) => name.endsWith('.json')).sort();
}

export async function readRecentAnswers(count) {
  const filenames = await listAnswerFilenames();
  const chosen = filenames.slice(-count).reverse();
  return Promise.all(chosen.map(async (name) => JSON.parse(await readFile(resolve(answersDirectory(), name), 'utf8'))));
}

export async function readAnswerById(idOrFilename) {
  const filenames = await listAnswerFilenames();
  const match = filenames.find((name) => name === idOrFilename || name === `${idOrFilename}.json` || answerIdFromFilename(name) === idOrFilename);
  if (!match) return undefined;
  return JSON.parse(await readFile(resolve(answersDirectory(), match), 'utf8'));
}

// A form that is still open leaves a pending file under ~/.ask-questions/pending/, written when
// the session URL is ready and removed on submit, cancel or Ctrl-C. A process killed without a
// chance to clean up leaves its file behind; --open notices the dead pid and prunes it.
export function pendingDirectory() {
  return resolve(homedir(), '.ask-questions', 'pending');
}

export async function writePending(record) {
  const directory = pendingDirectory();
  await mkdir(directory, { recursive: true });
  const filePath = resolve(directory, `${record.id}.json`);
  const tempPath = `${filePath}.tmp-${process.pid}`;
  // The URL carries the session token, so keep the file private to this user.
  await writeFile(tempPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(tempPath, filePath);
  return filePath;
}

export async function removePending(id) {
  try { await unlink(resolve(pendingDirectory(), `${id}.json`)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function pidAlive(pid, killFn = process.kill) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { killFn(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// Lists the forms still waiting. Entries whose process has died are reported once as
// "abandoned" and their files are deleted; unreadable files are skipped, never guessed at.
export async function listOpenForms({ isAlive = pidAlive } = {}) {
  let entries;
  try { entries = await readdir(pendingDirectory()); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const records = [];
  for (const name of entries.filter((entry) => entry.endsWith('.json')).sort()) {
    let record;
    try { record = JSON.parse(await readFile(resolve(pendingDirectory(), name), 'utf8')); } catch { continue; }
    if (isAlive(record.pid)) records.push({ ...record, state: 'pending' });
    else {
      await removePending(record.id ?? name.slice(0, -'.json'.length));
      records.push({ ...record, state: 'abandoned' });
    }
  }
  return records.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
}

function processCommand(pid) {
  try { return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

// Closes a waiting form by the pid in its pending record. The process itself is the server (the
// CLI is not wrapped), so SIGTERM cancels the form and closes the server. A record that is stale
// (process gone, or pid reused by another program) is refused and its file removed.
export async function closeForm(id, { killFn = process.kill, commandOf = processCommand, graceMs = 3_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!/^[a-f0-9]+$/.test(id)) throw new ContractError(`--close needs a form id from ask-questions --open, not ${JSON.stringify(id)}.`);
  const file = resolve(pendingDirectory(), `${id}.json`);
  let record;
  try { record = JSON.parse(await readFile(file, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') throw new ContractError(`no waiting form has id ${id}.`);
    throw new ContractError(`the pending record for ${id} is unreadable: ${error.message}`);
  }
  if (!pidAlive(record.pid, killFn)) {
    await removePending(id);
    throw new ContractError(`form ${id} is stale: process ${record.pid} is gone. Its record was removed.`);
  }
  if (!/ask-questions/.test(commandOf(record.pid))) {
    await removePending(id);
    throw new ContractError(`form ${id} is stale: pid ${record.pid} is no longer an ask-questions process. Nothing was signalled; its record was removed.`);
  }
  killFn(record.pid, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  while (pidAlive(record.pid, killFn) && Date.now() < deadline) await sleep(50);
  if (pidAlive(record.pid, killFn)) { try { killFn(record.pid, 'SIGKILL'); } catch { /* already gone */ } }
  await removePending(id);
  return { closed: id, pid: record.pid };
}

// `tailscale ip -4` is the one lookup: it needs neither a login check nor a daemon socket path,
// and it fails fast (ENOENT or a non-zero exit) when Tailscale is not installed or not up.
export function resolveBindAddress(useTailnet, { execFileFn = execFile, write = (text) => process.stderr.write(text) } = {}) {
  if (!useTailnet) return Promise.resolve({ address: '127.0.0.1', onTailnet: false });
  return new Promise((resolveAddress) => {
    execFileFn('tailscale', ['ip', '-4'], { timeout: 2_000 }, (error, stdout) => {
      const address = error ? '' : String(stdout).trim();
      if (!address) {
        write(`ask-questions: Could not determine a Tailscale address (${error ? error.message : 'empty output'}). Falling back to 127.0.0.1.\n`);
        resolveAddress({ address: '127.0.0.1', onTailnet: false });
        return;
      }
      resolveAddress({ address, onTailnet: true });
    });
  });
}

async function serve(payload, documents, messageHtml, messageBlockText, anchors, { noOpen, ding, askerPath, askerTmuxWindow, tailnet, images, pageQuestions = payload.questions }) {
  const metadata = askerMetadata(askerPath, askerTmuxWindow);
  const token = randomBytes(24).toString('hex');
  const index = await staticFile('index.html');
  const app = await staticFile('app.js');
  const annotate = await staticFile('annotate.js');
  const style = await staticFile('style.css');
  const criticmarkup = await readFile(criticmarkupPath);
  let complete;
  const finished = new Promise((resolveFinished) => { complete = resolveFinished; });
  let done = false;
  const completeOnce = (result) => { if (!done) { done = true; complete(result); } };
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const prefix = `/${token}`;
    try {
      if (!pathname.startsWith(prefix)) return send(response, 404, 'text/plain; charset=utf-8', 'Not found');
      // index.html links its own assets with relative paths (href="style.css",
      // src="app.js"), which the browser resolves against the page's own
      // final URL. The URL this process prints/opens already has a trailing
      // slash (see the `url` built below), but something downstream — an
      // address-bar paste, macOS `open` normalization, a hand-edited URL —
      // can still land the browser on exactly `/${token}` with no trailing
      // slash. Serving index.html there anyway (the `|| '/'` fallback below
      // would otherwise do that) silently breaks every relative asset:
      // "style.css" resolves to `/style.css` at the origin root instead of
      // `/${token}/style.css`, which 404s under this same prefix check, and
      // the page renders completely unstyled with no visible error. Redirect
      // to the slash-terminated form first so relative resolution is always
      // correct.
      if (pathname === prefix) {
        response.writeHead(302, { Location: `${prefix}/`, 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      const suffix = pathname.slice(prefix.length) || '/';
      if (request.method === 'GET' && suffix === '/') return send(response, 200, 'text/html; charset=utf-8', index);
      if (request.method === 'GET' && suffix === '/app.js') return send(response, 200, 'application/javascript; charset=utf-8', app);
      if (request.method === 'GET' && suffix === '/annotate.js') return send(response, 200, 'application/javascript; charset=utf-8', annotate);
      if (request.method === 'GET' && suffix === '/style.css') return send(response, 200, 'text/css; charset=utf-8', style);
      // The browser has no bundler and no client-side dependencies of its
      // own; criticmarkup is zero-dependency plain ESM, so it is served
      // verbatim from node_modules rather than copied into this repo.
      if (request.method === 'GET' && suffix === '/vendor/criticmarkup.js') return send(response, 200, 'application/javascript; charset=utf-8', criticmarkup);
      // Only images the payload referenced (recorded in `images` at launch) are served.
      // The id must match a registry key exactly, so nothing else on disk is reachable.
      if (request.method === 'GET' && suffix.startsWith('/img/')) {
        const entry = images?.files.get(suffix.slice('/img/'.length));
        if (!entry) return send(response, 404, 'text/plain; charset=utf-8', 'Not found');
        let data;
        try { data = await readFile(entry.path); } catch { return send(response, 404, 'text/plain; charset=utf-8', 'Not found'); }
        response.writeHead(200, {
          'Content-Type': entry.type,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        });
        response.end(data);
        return;
      }
      if (request.method === 'GET' && suffix === '/api/session') return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ title: payload.title, messageHtml, messageBlockText, questions: pageQuestions, documents, ...metadata }));
      if (request.method === 'POST' && suffix === '/api/submit') {
        const body = await requestBody(request);
        const answers = validateAnswers(payload, body.answers);
        const annotations = validateAnnotations(payload, anchors, body.annotations);
        const finalThoughts = validateFinalThoughts(body.finalThoughts);
        const quizAnswers = payload.questions
          .filter((question) => question.type === 'quiz')
          .map((question) => answers[question.id]);
        const score = quizAnswers.length
          ? {
            right: quizAnswers.filter((answer) => answer.correct).length,
            wrong: quizAnswers.filter((answer) => !answer.correct).length,
            disagree: quizAnswers.filter((answer) => answer.disagree).length,
            total: quizAnswers.length,
          }
          : undefined;
        const submitted = { version: 1, status: 'submitted', ...metadata, answers, annotations, ...(finalThoughts ? { finalThoughts } : {}), ...(score ? { score } : {}), submittedAt: new Date().toISOString() };
        const saved = await saveAnswers(submitted);
        process.stderr.write(`ask-questions: saved answers to ${saved.answersFile}\n`);
        send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
        completeOnce(saved);
        return;
      }
      if (request.method === 'POST' && suffix === '/api/cancel') {
        send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
        completeOnce({ version: 1, status: 'cancelled', ...metadata, answers: {}, annotations: {} });
        return;
      }
      return send(response, 404, 'text/plain; charset=utf-8', 'Not found');
    } catch (error) {
      const status = error instanceof ContractError ? 400 : 500;
      send(response, status, 'application/json; charset=utf-8', JSON.stringify({ error: error.message, issues: error.issues ?? [] }));
    }
  });
  const { address: bindAddress, onTailnet } = await resolveBindAddress(tailnet);
  await new Promise((resolveListen, rejectListen) => { server.once('error', rejectListen); server.listen(0, bindAddress, resolveListen); });
  const boundAddress = server.address();
  const url = `http://${bindAddress}:${boundAddress.port}/${token}/`;
  process.stderr.write(sessionUrlMessage(url));
  if (onTailnet) process.stderr.write(`ask-questions: bound to the Tailscale address ${bindAddress} -- open this URL from any other device on your tailnet.\n`);
  const pendingId = randomBytes(6).toString('hex');
  try {
    await writePending({
      id: pendingId,
      title: payload.title ?? payload.questions[0]?.prompt ?? payload.questions[0]?.id ?? '(untitled)',
      url,
      startedAt: new Date().toISOString(),
      pid: process.pid,
      askerPath,
    });
  } catch (error) {
    process.stderr.write(`ask-questions: could not record the pending form: ${error.message}\n`);
  }
  if (ding) playReadySound();
  if (!noOpen) openBrowser(url);
  const interrupt = () => completeOnce({ version: 1, status: 'cancelled', ...metadata, answers: {}, annotations: {} });
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const result = await finished;
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  await removePending(pendingId).catch(() => {});
  await new Promise((resolveClose) => server.close(resolveClose));
  return result;
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const args = parseArguments(argv);
    if (args.help) { process.stdout.write(HELP); return 0; }
    if (args.recent) {
      const records = await readRecentAnswers(args.recentCount);
      process.stdout.write(`${JSON.stringify(records)}\n`);
      return 0;
    }
    if (args.open) {
      process.stdout.write(`${JSON.stringify(await listOpenForms())}\n`);
      return 0;
    }
    if (args.close !== undefined) {
      process.stdout.write(`${JSON.stringify(await closeForm(args.close))}\n`);
      return 0;
    }
    if (args.presence) {
      process.stdout.write(`${JSON.stringify(readPresence())}\n`);
      return 0;
    }
    if (args.show !== undefined) {
      const record = await readAnswerById(args.show);
      if (!record) {
        process.stderr.write(`ask-questions: no saved answers match ${args.show}\n`);
        return 1;
      }
      process.stdout.write(`${JSON.stringify(record)}\n`);
      return 0;
    }
    if (!args.ignorePresence) {
      const presence = readPresence();
      if (presence.state === 'away') {
        process.stderr.write(refusalMessage(presence, args));
        return 1;
      }
    }
    const askerPath = process.cwd();
    const askerTmuxWindow = await lookupTmuxWindow();
    const { payload, pageQuestions, documents, messageHtml, messageBlockText, anchors, images } = await readPayload(args);
    const result = await serve(payload, documents, messageHtml, messageBlockText, anchors, { ...args, askerPath, askerTmuxWindow, images, pageQuestions });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'submitted' ? 0 : 2;
  } catch (error) {
    reportError(error);
    return 1;
  }
}

function isDirectEntryPoint() {
  try {
    return process.argv[1] !== undefined
      && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntryPoint()) main().then((code) => { process.exitCode = code; });
