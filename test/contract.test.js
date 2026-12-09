import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ContractError, parseArguments, resolveDocumentPath, validateAnnotations, validateAnswers, validateFinalThoughts, validatePayload } from '../lib/contract.js';

const payload = { version: 1, questions: [{ id: 'choice', prompt: 'Choose', type: 'single', required: true, options: [{ value: 'yes', label: 'Yes' }] }, { id: 'text', prompt: 'Explain', type: 'text' }] };

test('accepts valid payload and answers', () => {
  assert.equal(validatePayload(payload), payload);
  assert.deepEqual(validateAnswers(payload, [{ questionId: 'choice', value: 'yes', notes: '' }, { questionId: 'text', value: '', notes: 'optional' }]), {
    choice: { value: 'yes', notes: '' },
    text: { value: '', notes: 'optional' },
  });
});

test('preserves a __proto__ question id as an own keyed answer', () => {
  const protoPayload = {
    version: 1,
    questions: [{ id: '__proto__', prompt: 'Explain', type: 'text', required: true }],
  };
  const answers = validateAnswers(protoPayload, [{ questionId: '__proto__', value: 'Answer', notes: '' }]);
  assert.equal(Object.hasOwn(answers, '__proto__'), true);
  assert.deepEqual(answers.__proto__, { value: 'Answer', notes: '' });
  assert.deepEqual(JSON.parse(JSON.stringify(answers)), JSON.parse('{"__proto__":{"value":"Answer","notes":""}}'));
});

test('returns a contract error for a non-string text answer', () => {
  assert.throws(() => validateAnswers(payload, [{ questionId: 'choice', value: 'yes', notes: '' }, { questionId: 'text', value: 42, notes: '' }]), ContractError);
});

test('defaults choice questions to allowOther: true', () => {
  const singlePayload = { version: 1, questions: [{ id: 'choice', prompt: 'Choose', type: 'single', options: [{ value: 'yes', label: 'Yes' }] }] };
  validatePayload(singlePayload);
  assert.equal(singlePayload.questions[0].allowOther, true);

  const multiplePayload = { version: 1, questions: [{ id: 'choice', prompt: 'Choose', type: 'multiple', options: [{ value: 'yes', label: 'Yes' }] }] };
  validatePayload(multiplePayload);
  assert.equal(multiplePayload.questions[0].allowOther, true);

  const answers = validateAnswers(singlePayload, [{ questionId: 'choice', value: 'not-an-option', notes: '' }]);
  assert.equal(answers.choice.value, 'not-an-option');
});

test('leaves text questions without an allowOther field', () => {
  const textPayload = { version: 1, questions: [{ id: 'text', prompt: 'Explain', type: 'text' }] };
  validatePayload(textPayload);
  assert.equal(textPayload.questions[0].allowOther, undefined);
});

test('keeps an explicit allowOther: false as an opt-out', () => {
  const optOutPayload = { version: 1, questions: [{ id: 'choice', prompt: 'Choose', type: 'single', allowOther: false, options: [{ value: 'yes', label: 'Yes' }] }] };
  validatePayload(optOutPayload);
  assert.equal(optOutPayload.questions[0].allowOther, false);
  assert.throws(() => validateAnswers(optOutPayload, [{ questionId: 'choice', value: 'not-an-option', notes: '' }]), ContractError);
});

test('rejects duplicate question ids and invalid choice options', () => {
  assert.throws(() => validatePayload({ version: 1, questions: [{ id: 'same', prompt: 'One', type: 'single', options: [] }, { id: 'same', prompt: 'Two', type: 'invalid' }] }), ContractError);
  assert.throws(() => validatePayload({ version: 1, questions: [{ id: 'text', prompt: 'A text question', type: 'text', allowOther: true }] }), ContractError);
});

test('rejects invalid documents and lexical traversal', async () => {
  assert.throws(() => validatePayload({ version: 1, questions: payload.questions, documents: [{ id: 'a', title: 'A', markdown: 'x', path: 'x.md' }] }), ContractError);
  await assert.rejects(resolveDocumentPath('/tmp/base', '../outside.md'), ContractError);
});

test('accepts a boolean optIn on a document and rejects any other value', () => {
  const withDoc = (document) => ({ version: 1, questions: payload.questions, documents: [document] });
  assert.doesNotThrow(() => validatePayload(withDoc({ id: 'held', title: 'Held', markdown: 'x', optIn: true })));
  assert.doesNotThrow(() => validatePayload(withDoc({ id: 'held', title: 'Held', markdown: 'x', optIn: false })));
  assert.throws(() => validatePayload(withDoc({ id: 'held', title: 'Held', markdown: 'x', optIn: 'yes' })), ContractError);
});

test('rejects a document symlink that points outside the input directory', async () => {
  const baseDirectory = await mkdtemp(path.join(tmpdir(), 'ask-questions-base-'));
  const outsideDirectory = await mkdtemp(path.join(tmpdir(), 'ask-questions-outside-'));
  try {
    const outsideDocument = path.join(outsideDirectory, 'outside.md');
    await writeFile(outsideDocument, '# outside');
    await symlink(outsideDocument, path.join(baseDirectory, 'linked.md'));
    await assert.rejects(resolveDocumentPath(baseDirectory, 'linked.md'), ContractError);
  } finally {
    await Promise.all([rm(baseDirectory, { recursive: true, force: true }), rm(outsideDirectory, { recursive: true, force: true })]);
  }
});

const defaultParsedArguments = { help: false, json: undefined, file: undefined, noOpen: false, ding: true, tailnet: false, recent: false, recentCount: 10, show: undefined, open: false, close: undefined, presence: false, ignorePresence: false };

test('parses ding as enabled by default and lets the last ding flag win', () => {
  assert.deepEqual(parseArguments(['--json', '{}']), { ...defaultParsedArguments, json: '{}' });
  assert.deepEqual(parseArguments(['--json', '{}', '--no-ding']), { ...defaultParsedArguments, json: '{}', ding: false });
  assert.deepEqual(parseArguments(['--json', '{}', '--no-ding', '--ding']), { ...defaultParsedArguments, json: '{}', ding: true });
  assert.deepEqual(parseArguments(['--json', '{}', '--ding', '--no-ding']), { ...defaultParsedArguments, json: '{}', ding: false });
});

test('parses input mode arguments and rejects mixed modes', () => {
  assert.deepEqual(parseArguments(['--json', '{}', '--no-open', '--ding']), { ...defaultParsedArguments, json: '{}', noOpen: true, ding: true });
  assert.throws(() => parseArguments(['--json', '{}', '--file', 'request.json']), ContractError);
});

test('parses --tailnet, --recent (with and without a count), and --show', () => {
  assert.deepEqual(parseArguments(['--json', '{}', '--tailnet']), { ...defaultParsedArguments, json: '{}', tailnet: true });
  assert.deepEqual(parseArguments(['--recent']), { ...defaultParsedArguments, recent: true, recentCount: 10 });
  assert.deepEqual(parseArguments(['--recent', '5']), { ...defaultParsedArguments, recent: true, recentCount: 5 });
  assert.deepEqual(parseArguments(['--show', 'abc123']), { ...defaultParsedArguments, show: 'abc123' });
  assert.throws(() => parseArguments(['--recent', '--json', '{}']), ContractError);
  assert.throws(() => parseArguments(['--show', 'abc123', '--file', 'request.json']), ContractError);
  assert.throws(() => parseArguments(['--recent', '--show', 'abc123']), ContractError);
  assert.throws(() => parseArguments(['--recent', '--recent']), ContractError);
  assert.throws(() => parseArguments(['--show']), ContractError);
});

const annotationPayload = {
  version: 1,
  message: 'A message',
  questions: [{ id: 'choice', prompt: 'Which risk needs attention?', type: 'single', options: [{ value: 'rollback', label: 'Rollback', description: 'Revert the release.' }] }],
};
const annotationAnchors = {
  message: { '0-1': 'A message' },
  documents: { notes: { '0-1': 'Some notes.' } },
};

test('returns an empty object when no annotations were submitted', () => {
  assert.deepEqual(validateAnnotations(annotationPayload, annotationAnchors, undefined), {});
});

test('rejects a non-object annotations value', () => {
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, 'nope'), ContractError);
});

test('accepts a highlight on each of the four annotatable surfaces and keeps only the entries actually annotated', () => {
  const result = validateAnnotations(annotationPayload, annotationAnchors, {
    message: { '0-1': 'A {==message==}' },
    documents: { notes: { '0-1': '{==Some==} notes.' } },
    questions: {
      choice: {
        prompt: 'Which {==risk==}{>>be specific<<} needs attention?',
        options: { rollback: '{==Revert==} the release.' },
      },
    },
  });
  assert.deepEqual(result, {
    message: { '0-1': 'A {==message==}' },
    documents: { notes: { '0-1': '{==Some==} notes.' } },
    questions: { choice: { prompt: 'Which {==risk==}{>>be specific<<} needs attention?', options: { rollback: '{==Revert==} the release.' } } },
  });
});

test('omits documents/questions with no annotated blocks at all', () => {
  assert.deepEqual(validateAnnotations(annotationPayload, annotationAnchors, { documents: {}, questions: {} }), {});
});

test('rejects a message annotation when the request has no message', () => {
  const anchorsWithoutMessage = { message: null, documents: {} };
  assert.throws(() => validateAnnotations(annotationPayload, anchorsWithoutMessage, { message: { '0-1': 'x' } }), ContractError);
});

test('rejects an unknown block id, document id, question id, and option value', () => {
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { message: { '9-9': 'x' } }), ContractError);
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { documents: { missing: { '0-1': 'x' } } }), ContractError);
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { documents: { notes: { '9-9': 'x' } } }), ContractError);
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { questions: { missing: { prompt: 'x' } } }), ContractError);
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { questions: { choice: { options: { missing: 'x' } } } }), ContractError);
});

test('rejects annotated text that does not clear back to exactly the original text', () => {
  // Edited text, not just marked-up text: the server, not the browser, is
  // the authority on what a block's plain text is.
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { message: { '0-1': 'A {==different message==}' } }), ContractError);
  // Stray/unterminated CriticMarkup markup also fails the clearAnnotations comparison.
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { message: { '0-1': 'A {==message' } }), ContractError);
});

test('rejects a comment attached to an empty highlight', () => {
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { message: { '0-1': 'A message{====}{>>orphaned comment<<}' } }), ContractError);
});

test('rejects a non-string annotated value', () => {
  assert.throws(() => validateAnnotations(annotationPayload, annotationAnchors, { message: { '0-1': 42 } }), ContractError);
});

test('rejects a "__proto__" block/document id that was never a real anchor, instead of resolving it through the prototype chain', () => {
  // A plain-object index read on "__proto__" returns Object.prototype
  // instead of correctly missing, unless the guard uses Object.hasOwn.
  // This asserts the rejection reason is the ordinary "not a known ..."
  // issue, not a comparison against an object that happened to fail for
  // an unrelated reason.
  // Object literal syntax with a literal "__proto__" key does not create an
  // own property at all (it either sets the prototype or, for a non-object
  // value like these, is ignored) — Object.fromEntries is what actually
  // produces an own "__proto__" property, the same as JSON.parse does for
  // real submitted input.
  const messageResult = (() => {
    try {
      validateAnnotations(annotationPayload, annotationAnchors, { message: Object.fromEntries([['__proto__', 'x']]) });
    } catch (error) {
      return error;
    }
    throw new Error('expected a ContractError');
  })();
  assert.ok(messageResult instanceof ContractError);
  assert.ok(messageResult.issues.some((issueEntry) => issueEntry.location === 'annotations.message.__proto__' && issueEntry.message === 'is not a known block in the message'));

  assert.throws(
    () => validateAnnotations(annotationPayload, annotationAnchors, { documents: Object.fromEntries([['__proto__', { '0-1': 'x' }]]) }),
    (error) => error instanceof ContractError && error.issues.some((issueEntry) => issueEntry.location === 'annotations.documents.__proto__' && issueEntry.message === 'is not a known document'),
  );

  assert.throws(
    () => validateAnnotations(annotationPayload, annotationAnchors, { documents: { notes: Object.fromEntries([['__proto__', 'x']]) } }),
    (error) => error instanceof ContractError && error.issues.some((issueEntry) => issueEntry.location === 'annotations.documents.notes.__proto__' && issueEntry.message === 'is not a known block in this document'),
  );
});

test('preserves a __proto__ document id as an own keyed entry', () => {
  // Object literal syntax and plain bracket assignment both route a
  // "__proto__" key through Object.prototype's accessor instead of
  // creating an own property, unlike JSON.parse (and Object.fromEntries)
  // on real input — so the fixtures here must go through fromEntries too,
  // to actually exercise the case a submitted payload can produce.
  const anchors = { message: null, documents: Object.fromEntries([['__proto__', { '0-1': 'x' }]]) };
  const body = { documents: Object.fromEntries([['__proto__', { '0-1': '{==x==}' }]]) };
  const result = validateAnnotations(annotationPayload, anchors, body);
  assert.equal(Object.hasOwn(result.documents, '__proto__'), true);
  assert.deepEqual(result.documents.__proto__, { '0-1': '{==x==}' });
});

test('accepts a quiz question and normalises correct/answer/disagree', () => {
  const quizPayload = {
    version: 1,
    questions: [{
      id: 'quiz-1',
      prompt: 'Pick the right one',
      type: 'quiz',
      answer: 'a',
      why: 'Because the spec says so',
      cite: 'Section 2.1',
      options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B', whyWrong: 'B contradicts section 2.1' }],
    }],
  };
  validatePayload(quizPayload);
  assert.equal(quizPayload.questions[0].allowDisagree, true);
  assert.equal(quizPayload.questions[0].allowOther, undefined);

  const correct = validateAnswers(quizPayload, [{ questionId: 'quiz-1', value: 'a', notes: '', disagree: false }]);
  assert.deepEqual(correct['quiz-1'], { value: 'a', notes: '', correct: true, answer: 'a', disagree: false });

  const wrong = validateAnswers(quizPayload, [{ questionId: 'quiz-1', value: 'b', notes: 'I disagree', disagree: true }]);
  assert.deepEqual(wrong['quiz-1'], { value: 'b', notes: 'I disagree', correct: false, answer: 'a', disagree: true });
});

test('rejects a quiz answer that is not one of the question\'s option values', () => {
  const quizPayload = {
    version: 1,
    questions: [{ id: 'quiz-1', prompt: 'Pick', type: 'quiz', answer: 'not-an-option', options: [{ value: 'a', label: 'A' }] }],
  };
  assert.throws(() => validatePayload(quizPayload), ContractError);
});

test('rejects allowOther on a quiz question', () => {
  const quizPayload = {
    version: 1,
    questions: [{ id: 'quiz-1', prompt: 'Pick', type: 'quiz', answer: 'a', allowOther: true, options: [{ value: 'a', label: 'A' }] }],
  };
  assert.throws(() => validatePayload(quizPayload), ContractError);
});

test('parses --presence and --ignore-presence, and rejects --presence with a launch or other mode', () => {
  assert.deepEqual(parseArguments(['--presence']), { ...defaultParsedArguments, presence: true });
  assert.deepEqual(parseArguments(['--json', '{}', '--ignore-presence']), { ...defaultParsedArguments, json: '{}', ignorePresence: true });
  assert.throws(() => parseArguments(['--presence', '--json', '{}']), ContractError);
  assert.throws(() => parseArguments(['--presence', '--open']), ContractError);
});

const wwPayload = (options, answer = 'a') => ({
  version: 1,
  questions: [{ id: 'quiz-1', prompt: 'Pick', type: 'quiz', answer, options }],
});

test('accepts a quiz whose wrong options all carry whyWrong and records the chosen option', () => {
  const payload = wwPayload([{ value: 'a', label: 'A' }, { value: 'b', label: 'B', whyWrong: 'B ignores the cap.' }]);
  validatePayload(payload);
  const wrong = validateAnswers(payload, [{ questionId: 'quiz-1', value: 'b', notes: '', disagree: false }]);
  assert.equal(wrong['quiz-1'].value, 'b');
  assert.equal(wrong['quiz-1'].correct, false);
  const right = validateAnswers(payload, [{ questionId: 'quiz-1', value: 'a', notes: '', disagree: false }]);
  assert.equal(right['quiz-1'].value, 'a');
  assert.equal(right['quiz-1'].correct, true);
});

test('rejects a quiz wrong option without whyWrong, saying this is what makes the quiz teach', () => {
  const payload = wwPayload([{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C', whyWrong: '  ' }]);
  assert.throws(() => validatePayload(payload), (error) => {
    assert.ok(error instanceof ContractError);
    const text = JSON.stringify(error.issues);
    assert.match(text, /options\[1\]\.whyWrong/);
    assert.match(text, /options\[2\]\.whyWrong/);
    assert.match(text, /This is what makes the quiz teach/);
    return true;
  });
});

test('rejects whyWrong on the answer option and on non-quiz options', () => {
  assert.throws(() => validatePayload(wwPayload([{ value: 'a', label: 'A', whyWrong: 'x' }, { value: 'b', label: 'B', whyWrong: 'y' }])), ContractError);
  assert.throws(() => validatePayload({ version: 1, questions: [{ id: 's', prompt: 'P', type: 'single', options: [{ value: 'a', label: 'A', whyWrong: 'x' }] }] }), ContractError);
});

test('final thoughts are optional, trimmed, a string, and at most 10000 characters', () => {
  assert.equal(validateFinalThoughts(undefined), '');
  assert.equal(validateFinalThoughts('   '), '');
  assert.equal(validateFinalThoughts('  ship it \n'), 'ship it');
  assert.throws(() => validateFinalThoughts(5), ContractError);
  assert.throws(() => validateFinalThoughts('x'.repeat(10001)), ContractError);
  assert.equal(validateFinalThoughts('x'.repeat(10000)).length, 10000);
});

// --- Question description and source (optional Markdown fields under the prompt) ---

test('accepts description and source on any question type, and an old payload without them is unchanged', () => {
  const described = { version: 1, questions: [
    { id: 'a', prompt: 'Ship it?', type: 'single', description: 'Two **facts**.\n\n- one\n- two', source: 'set `abc`, 2026-12-08', options: [{ value: 'y', label: 'Yes' }] },
    { id: 'b', prompt: 'Why?', type: 'text', description: 'Background.' },
  ] };
  assert.equal(validatePayload(described), described);
  assert.equal(Object.hasOwn(payload.questions[0], 'description'), false);
  assert.equal(validatePayload(payload), payload);
});

test('rejects an empty or non-string description or source', () => {
  for (const field of ['description', 'source']) {
    for (const bad of ['', 7, null, ['x']]) {
      const bad1 = { version: 1, questions: [{ id: 'a', prompt: 'Q?', type: 'text', [field]: bad }] };
      assert.throws(() => validatePayload(bad1), (error) => error instanceof ContractError && error.issues.some((item) => item.location === `questions[0].${field}`));
    }
  }
});

const describedPayload = {
  version: 1,
  questions: [{ id: 'q', prompt: 'Ship it?', type: 'text', description: 'First para.\n\nSecond para.' }, { id: 'plain', prompt: 'Plain?', type: 'text' }],
};
const describedAnchors = { message: null, documents: {}, questions: { q: { '0-1': 'First para.', '2-3': 'Second para.' } } };

test('accepts a comment on a question description block and keeps it under questions.<id>.description', () => {
  const result = validateAnnotations(describedPayload, describedAnchors, { questions: { q: { description: { '2-3': 'Second {==para==}{>>why<<}.' } } } });
  assert.deepEqual(result, { questions: { q: { description: { '2-3': 'Second {==para==}{>>why<<}.' } } } });
});

test('rejects a description comment on an unknown block, altered text, a question with no description, or a non-object', () => {
  const bad = (annotations) => assert.throws(() => validateAnnotations(describedPayload, describedAnchors, { questions: annotations }), ContractError);
  bad({ q: { description: { '9-9': 'x' } } });
  bad({ q: { description: { '0-1': 'Changed {==text==}.' } } });
  bad({ plain: { description: { '0-1': 'x' } } });
  bad({ q: { description: 'First para.' } });
});

test('a description comment is rejected when the anchors carry no questions map (old callers)', () => {
  assert.throws(() => validateAnnotations(describedPayload, { message: null, documents: {} }, { questions: { q: { description: { '0-1': 'First para.' } } } }), ContractError);
});
