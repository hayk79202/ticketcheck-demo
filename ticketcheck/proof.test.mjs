// node --test "ticketcheck/*.test.mjs"
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { describeText, makeText, prove, recipeProblem, recipeSchema, textSchema } from './proof.mjs';
import { buildReport, isNoise, mergeFindings, toMarkdown } from './bug-report.mjs';

let server;
let env;
let calls = 0;
before(async () => {
  // Fake app: names up to 10 characters; every third call to /api/flaky fails.
  server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const name = raw ? JSON.parse(raw).name : '';
    if (req.url === '/api/flaky') res.statusCode = ++calls % 2 ? 500 : 200;
    else if (req.url === '/api/items') res.statusCode = name.length > 10 ? 400 : 201;
    else res.statusCode = 404;
    res.end(JSON.stringify({ id: 7 }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  env = { appUrl: `http://127.0.0.1:${server.address().port}`, cookieFor: (u) => `user=${u}` };
});
after(() => server.close());

const post = (body, path = '/api/items') => ({ do: 'api', method: 'POST', path, asUser: 'a', body });
const recipe = (over) => ({ title: 'Name is rejected', criterion: 1, steps: [post({ name: { length: 10 } })], correct: { status: 201 }, observed: { status: 400 }, ...over });

test('text is built to the exact length', () => {
  assert.equal(makeText({ length: 120 }).length, 120);
  assert.equal(makeText({ length: 120, spacesBefore: 2, spacesAfter: 3 }).length, 125);
  assert.equal(describeText(makeText({ length: 120, spacesAfter: 3 })), '123 characters, 120 after trimming');
  assert.equal(describeText(makeText({ char: ' ', length: 5 })), '5 characters, only spaces');
  assert.equal(textSchema.safeParse('a'.repeat(61)).success, false);
});

test('verdicts', async () => {
  assert.equal((await prove(env, recipe({}))).verdict, 'disproved');
  assert.equal((await prove(env, recipe({ steps: [post({ name: { length: 11 } })] }))).verdict, 'confirmed');
  assert.equal((await prove(env, recipe({ steps: [post({}, '/api/flaky')], correct: { status: 200 }, observed: { status: 500 } }))).verdict, 'unstable');
  assert.equal((await prove(env, recipe({ correct: { status: 200 }, observed: { status: 500 } }))).verdict, 'invalid');
});

test('a failed preparation step or an unreachable app proves nothing', async () => {
  assert.equal((await prove(env, recipe({ steps: [post({}, '/api/nope'), post({ name: { length: 11 } })] }))).verdict, 'invalid');
  assert.equal((await prove({ ...env, appUrl: 'http://127.0.0.1:1' }, recipe({}))).verdict, 'invalid');
});

test('a claim about one length cannot be proven with another', () => {
  assert.match(recipeProblem(recipe({ title: 'Exactly 10-character name rejected', steps: [post({ name: { length: 12 } })] })), /other lengths/);
  assert.equal(recipeProblem(recipe({ title: 'Name of 10 characters padded with 2 spaces rejected', steps: [post({ name: { length: 10, spacesAfter: 2 } })] })), null);
});

test('other hosts and non-API paths are refused', () => {
  const schema = recipeSchema(['a']);
  for (const path of ['https://example.com/api/x', '//example.com/api/x', '/admin']) assert.equal(schema.safeParse(recipe({ steps: [post({}, path)] })).success, false);
});

const finding = (title, over = {}) => ({ title, kind: 'issue', expected: 'x is saved', actual: 'y is shown', ...over });

test('repeats are merged, different lengths are not', () => {
  const groups = mergeFindings([finding('Blank name accepted and saved'), finding('Blank name accepted by API'), finding('Name of 10 characters rejected'), finding('Name of 11 characters rejected')]);
  assert.deepEqual(groups.map((g) => g.count), [2, 1, 1]);
});

test('empty findings are removed, real ones mentioning a placeholder field are kept', () => {
  assert.equal(isNoise(finding('Something', { expected: 'placeholder', actual: 'placeholder' })), true);
  assert.equal(isNoise(finding('Placeholder finding to be removed')), true);
  assert.equal(isNoise(finding('Search placeholder text is missing')), false);
});

test('the report separates confirmed, unproven and rejected, and ignores old proofs', async () => {
  const at = '2026-01-01T00:00:05.000Z';
  const bug = recipe({ title: 'Long name rejected', steps: [post({ name: { length: 11 } })] });
  const no = recipe({ title: 'Normal name rejected wrongly' });
  const proofs = [
    { at, recipe: bug, ...(await prove(env, bug)) },
    { at, recipe: no, ...(await prove(env, no)) },
    { at: '2025-01-01T00:00:00.000Z', recipe: recipe({ title: 'Old proof' }), verdict: 'confirmed', replays: [{ log: [] }] },
  ];
  const run = { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:01:00.000Z', explore: { ended: 'finished', findings: [finding(bug.title), finding(no.title), finding('Page looks odd')] } };
  const r = buildReport({ run }, proofs);
  assert.deepEqual([r.confirmed.length, r.disproved.length, r.unproven.length], [1, 1, 1]);
  assert.match(toMarkdown(r), /\*\*1 confirmed bug\*\*/);
});
