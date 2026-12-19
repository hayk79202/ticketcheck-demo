// node --test "ticketcheck/*.test.mjs"
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { chromium } from 'playwright-core';
import { fillStep, prove, tryOnPage, recipeProblem, recipeSchema, textSchema } from './proof.mjs';
import { loadApp } from './app.mjs';
import { compactJson, newPart } from './text.mjs';
import { proofTools } from './tools.mjs';
import { acceptedCalls, conclude, proveFindings, ticketOf } from './prove-findings.mjs';
import { dateText, describeText, makeText, shorten } from './text.mjs';
import { buildReport, isNoise, mergeFindings, toMarkdown } from './bug-report.mjs';

let server;
let env;
let calls = 0;
before(async () => {
  // Fake app: names up to 10 characters; /api/flaky fails every second time; search only matches the start.
  server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const name = raw ? JSON.parse(raw).name : '';
    const url = new URL(req.url, 'http://x');
    let body = { id: 7 };
    if (url.pathname === '/') {
      res.setHeader('content-type', 'text/html');
      return res.end(`<main><h1>Fake app</h1><input aria-label="Name"><ul><li>one</li><li>one more</li></ul><p role="alert"></p>
        <button onclick="document.querySelector('li').textContent = prompt('New name') ?? 'cancelled'">Rename</button>
        <button onclick="document.querySelector('[role=alert]').textContent = 'No'">Add</button></main>`);
    }
    if (url.pathname === '/api/owners') body = { items: [{ id: 1, name: 'Seed', by: 'owner cara' }, { id: 2, name: 'Copy "1"', by: 'owner ben' }] };
    else if (url.pathname === '/api/cut') body = { id: 7, name: name.slice(0, 20) };
    else if (url.pathname === '/api/flaky') res.statusCode = ++calls % 2 ? 500 : 200;
    else if (url.pathname === '/api/items' && req.method === 'GET') body = [{ id: 1, name: 'Big box' }].filter((i) => i.name.startsWith(url.searchParams.get('q') ?? ''));
    else if (url.pathname === '/api/lazy') body = { id: 7, name: 'old name' };
    else if (url.pathname === '/api/items') res.statusCode = name.length > 10 ? 400 : 201;
    else res.statusCode = 404;
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  env = { patience: 500, appUrl: `http://127.0.0.1:${server.address().port}`, headersFor: async (_, u) => ({ cookie: `user=${u}` }), ticket: 'Names up to 10 characters. Otherwise show "Name is too long". Others get a 403 error.' };
});
after(() => server.close());

const post = (body, path = '/api/items') => ({ do: 'api', method: 'POST', path, asUser: 'a', body });
const get = (path) => ({ do: 'api', method: 'GET', path, asUser: 'a' });
const recipe = (over) => ({ criterion: 1, steps: [post({ name: { length: 10 } })], expected: { is: 'accepted' }, ...over });
const verdict = async (over, title = 'Name is rejected') => (await prove(env, title, recipe(over))).verdict;

test('text and dates are built exactly', () => {
  assert.equal(makeText({ length: 120 }).length, 120);
  assert.equal(makeText({ length: 120, spacesBefore: 2, spacesAfter: 3 }).length, 125);
  assert.equal(describeText(makeText({ length: 120, spacesAfter: 3 })), '123 characters, 120 after trimming');
  assert.equal(describeText(makeText({ char: ' ', length: 5 })), '5 characters, only spaces');
  assert.equal(describeText('for client'), '"for client"');
  assert.equal(shorten(`- text: ${'a'.repeat(120)} end`), '- text: [a x120] end');
  assert.equal(textSchema.safeParse('a'.repeat(61)).success, false);
  assert.equal(makeText(textSchema.parse({ daysFromToday: -1 })), dateText(-1));
  assert.equal(new Date(dateText(1)) - new Date(dateText(0)), 86_400_000);
});

test('verdicts', async () => {
  assert.equal(await verdict({}), 'asExpected');
  assert.equal(await verdict({ steps: [post({ name: { length: 11 } })] }), 'confirmed');
  assert.equal(await verdict({ steps: [post({ name: { length: 11 } })], expected: { is: 'refused' } }), 'asExpected');
  assert.equal(await verdict({ steps: [post({}, '/api/flaky')] }), 'unstable');
});

test('a status number counts only when the ticket names it', async () => {
  const steps = [post({ name: { length: 11 } })];
  assert.equal(await verdict({ steps, expected: { is: 'refused', status: 422 } }), 'asExpected');
  assert.equal(await verdict({ steps, expected: { is: 'refused', status: 403 } }), 'confirmed');
});

test('lists: a missing item is a bug only when it is known to exist', async () => {
  assert.equal(await verdict({ steps: [get('/api/items?q=box')], expected: { is: 'listed', text: 'Big box' } }), 'confirmed');
  assert.equal(await verdict({ steps: [get('/api/items?q=Big')], expected: { is: 'listed', text: 'Big box' } }), 'asExpected');
  assert.equal(await verdict({ steps: [get('/api/items?q=box')], expected: { is: 'listed', text: 'Big bax' } }), 'invalid');
});

test('a text is checked inside one row, not anywhere in the list', async () => {
  const steps = [post({ name: 'x' }), get('/api/owners')];
  const listed = (text, inRow) => ({ steps, expected: { is: 'listed', text, inRow } });
  assert.equal(await verdict(listed('owner cara')), 'asExpected');
  assert.equal(await verdict(listed('owner cara', 'Copy "1"')), 'confirmed');
  assert.equal(await verdict(listed('owner ben', 'Copy "1"')), 'asExpected');
  assert.equal(await verdict(listed('owned by cara', 'Copy "1"')), 'invalid'); // guessed wording
  assert.equal(await verdict(listed('owner cara', 'Nobody')), 'invalid'); // no such row
});

test('a long text that was cut off counts as accepted', async () => {
  assert.equal(await verdict({ steps: [post({ name: { length: 30 } }, '/api/cut')], expected: { is: 'refused' } }), 'confirmed');
});

test('a failed preparation step, a missing item or an unreachable app proves nothing', async () => {
  assert.equal(await verdict({ steps: [post({}, '/api/nope'), post({ name: { length: 11 } })] }), 'invalid');
  assert.equal(await verdict({ steps: [post({}, '/api/nope')] }), 'invalid');
  assert.equal((await prove({ ...env, appUrl: 'http://127.0.0.1:1' }, 'Name is rejected', recipe({}))).verdict, 'invalid');
});

test('an answer of 200 that ignored the value proves nothing', async () => {
  const result = await prove(env, 'Name is accepted', recipe({ steps: [post({ name: 'new name' }, '/api/lazy')], expected: { is: 'refused' } }));
  assert.equal(result.verdict, 'invalid');
  assert.match(result.reason, /ignored "name"/);
  assert.equal(await verdict({ steps: [post({ name: ' old name ' }, '/api/lazy')], expected: { is: 'refused' } }), 'confirmed');
});

test('a refused click before the last step, or a text that fits two rows, proves nothing', async () => {
  const fill = { do: 'fill', label: 'Name', text: 'x' };
  const expected = { is: 'listed', text: 'x' };
  assert.match((await prove(env, 'x', recipe({ steps: [fill, { do: 'click', button: 'Add' }, fill], expected }))).reason, /step 2 was refused/);
  assert.match((await prove(env, 'x', recipe({ steps: [{ do: 'click', button: 'Rename', inRow: 'one' }], expected }))).reason, /2 rows contain/);
});

test('every replay gets its own app, which is always closed, and the old version is compared', async () => {
  const opened = [];
  const open = (which, url = env.appUrl) => async () => {
    const app = { which, closed: 0 };
    opened.push(app);
    return { appUrl: url, close: async () => app.closed++ };
  };
  const long = recipe({ steps: [post({ name: { length: 11 } })] });
  const same = await prove({ ...env, openApp: open('new'), openOldApp: open('old') }, 'Name is rejected', long);
  assert.equal(same.old.is, 'same');
  assert.deepEqual(opened.map((a) => [a.which, a.closed]), [['new', 1], ['new', 1], ['old', 1]]);
  const gone = await prove({ ...env, openApp: open('new'), openOldApp: open('old', 'http://127.0.0.1:1') }, 'Name is rejected', long);
  assert.equal(gone.old.is, 'notPossible');
  const noStart = await prove({ ...env, openApp: async () => { throw new Error('did not start'); } }, 'Name is rejected', long);
  assert.equal(noStart.verdict, 'invalid');
});

test('on the live page the state stays, and only our answer reaches a prompt', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    let engineSaw = 0;
    context.on('dialog', (d) => { engineSaw++; void d.dismiss(); });
    const livePage = await context.newPage();
    await livePage.goto(env.appUrl);
    const renamed = await tryOnPage(env, [{ do: 'click', button: 'Rename', promptText: 'renamed' }], { livePage });
    assert.equal(renamed.error, undefined);
    assert.equal(engineSaw, 0);
    assert.match((await tryOnPage(env, [{ do: 'fill', label: 'Name', text: 'x' }], { livePage })).shows, /renamed/);
    await livePage.getByRole('button', { name: 'Rename' }).click();
    assert.equal(engineSaw, 1);
    assert.equal(livePage.isClosed(), false);
  } finally {
    await browser.close();
  }
});

test('recipes that cannot prove the report are refused', () => {
  const problem = (title, over) => recipeProblem(env, title, recipe(over));
  const page = (last, expected) => ({ steps: [{ do: 'fill', label: 'Name', text: 'x' }, last], expected });
  assert.match(problem('Exactly 10-character name rejected', { steps: [post({ name: { length: 12 } })] }), /other lengths/);
  assert.equal(problem('Names over 10 characters accepted', { steps: [post({ name: { length: 11 } })] }), null);
  assert.equal(problem('Name of 10 characters padded with 2 spaces rejected', { steps: [post({ name: { length: 10, spacesAfter: 2 } })] }), null);
  assert.match(problem('x', page({ do: 'click', button: 'Add' }, { is: 'message', text: 'Items: 9' })), /does not contain/);
  assert.equal(problem('x', page({ do: 'click', button: 'Add' }, { is: 'message', text: 'Name is too long' })), null);
  assert.match(problem('x', { expected: { is: 'counter', label: 'Items:', change: 1 } }), /on the page/);
  assert.match(problem('x', { steps: [{ do: 'select', label: 'User', option: 'A' }], expected: { is: 'accepted' } }), /form/);
});

test('other hosts and non-API paths are refused', () => {
  const schema = recipeSchema(['a']);
  for (const path of ['https://example.com/api/x', '//example.com/api/x', '/admin']) assert.equal(schema.safeParse(recipe({ steps: [post({}, path)] })).success, false);
});

const finding = (title, over = {}) => ({ title, kind: 'issue', expected: 'x is saved', actual: 'y is shown', reproduction: ['do it'], ...over });
const check = (v, over = {}) => ({ verdict: v, reason: 'r', replays: [{ log: ['step'], saw: 'HTTP 400' }], recipe: recipe(over) });

test('turning the expectation around after a pass is not proof', () => {
  const flipped = [check('asExpected'), check('confirmed', { expected: { is: 'refused' } })];
  assert.equal(conclude(flipped).verdict, 'unproven');
  assert.equal(conclude([...flipped].reverse()).verdict, 'unproven');
  // A better test after a first one that missed the problem is fine.
  assert.equal(conclude([check('asExpected'), check('confirmed', { steps: [post({ name: { length: 11 } })] })]).verdict, 'confirmed');
  assert.equal(conclude([check('asExpected')]).verdict, 'notSeen');
  assert.equal(conclude([check('invalid')]).verdict, 'unproven');
  // Could not repeat it, then checked something easier: the report must not be pushed down.
  assert.equal(conclude([check('invalid'), check('asExpected', { steps: [post({ name: 'b' }, '/api/other')] })]).verdict, 'unproven');
  // The same check with corrected preparation still counts.
  assert.equal(conclude([check('invalid', { steps: [post({ nme: 'b' }), post({ name: 'c' })] }), check('asExpected', { steps: [post({ name: 'b' }), post({ name: 'c' })] })]).verdict, 'notSeen');
  assert.equal(conclude([]).verdict, 'unproven');
  assert.equal(conclude([], 'not in the ticket').verdict, 'outside');
  assert.equal(conclude([check('asExpected')], 'not in the ticket').verdict, 'outside');
  assert.equal(conclude([check('confirmed')], 'not in the ticket').verdict, 'confirmed');
});

const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
const say = (text) => ({ content: [{ type: 'text', text }], finishReason: { unified: 'stop' }, usage, warnings: [] });
const callTool = (toolName, input) => ({ content: [{ type: 'tool-call', toolCallId: `c${Math.random()}`, toolName, input: JSON.stringify(input) }], finishReason: { unified: 'tool-calls' }, usage, warnings: [] });
const callCheck = (input) => callTool('check', input);
const app = () => ({ ...env, users: ['a'], usersHelp: 'a' });
async function run(answers, findings) {
  let n = 0;
  const model = new MockLanguageModelV4({ doGenerate: async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (a instanceof Error) throw a; return a; } });
  return { out: await proveFindings({ findings, ticket: env.ticket, model, modelName: 'm', app: app() }), calls: () => n };
}

test('every report gets a check, even when the AI first only talks', async () => {
  const long = recipe({ steps: [post({ name: { length: 11 } })] });
  const { out, calls: n } = await run([say('Looks fine to me'), callCheck(long)], [finding('Long name rejected')]);
  assert.equal(out.results[0].verdict, 'confirmed');
  assert.equal(n(), 2);
  assert.equal(out.usage.inputTokens, 20);
});

test('checks per report are limited, wrong recipes can be fixed, and a broken AI call loses nothing', async () => {
  const bad = recipe({ steps: [get('/api/items?q=box')], expected: { is: 'listed', text: 'Nope' } });
  const good = recipe({ steps: [get('/api/items?q=box')], expected: { is: 'listed', text: 'Big box' } });
  assert.equal((await run([callCheck(bad), callCheck(good)], [finding('Search misses the middle')])).out.results[0].verdict, 'confirmed');
  const endless = await run([callCheck(bad)], [finding('Search misses the middle')]);
  assert.equal(endless.out.results[0].checks.length, 5);
  assert.equal(endless.out.results[0].verdict, 'unproven');
  const broken = (await run([new Error('no credit')], [finding('Search misses the middle')])).out;
  assert.equal(broken.results[0].failed, true);
  assert.match(toMarkdown(buildReport({ run: { explore: { ended: 'finished', findings: [finding('Search misses the middle')] } } }, broken)), /Not proven \(1\)/);
});

test('the same steps cannot answer two different reports, and a report outside the ticket is only a remark', async () => {
  const steps = recipe({ steps: [post({ name: { length: 9 } })] });
  const { out } = await run([callCheck(steps), say('done'), callCheck(steps), callTool('notInTicket', { reason: 'The ticket says nothing about search' })], [finding('Adding a name is refused'), finding('Search ignores capital letters')]);
  assert.deepEqual(out.results.map((r) => r.verdict), ['notSeen', 'outside']);
  assert.match(out.results[1].checks[0].reason, /already tested another report/);
  assert.match(toMarkdown(buildReport({ run: { explore: { ended: 'finished', findings: [] } } }, out)), /Not covered by the ticket \(1\)[\s\S]*Search ignores capital letters/);
});

test('an impossible date is another problem than a date too far away', () => {
  const at = (title, due) => result(title, 'confirmed', check('confirmed', { steps: [post({ name: 'x', due })], expected: { is: 'refused' } }));
  const r = buildReport(report([]), { results: [at('366 days', { daysFromToday: 366 }), at('400 days', { daysFromToday: 400 }), at('30 February', '2027-02-30'), at('month 13', '2027-13-45'), at('yesterday', { daysFromToday: -1 })] });
  assert.deepEqual(r.confirmed.map((b) => b.title), ['366 days', '30 February', 'yesterday']);
});

test('repeats are merged, different lengths are not', () => {
  const groups = mergeFindings([finding('Blank name accepted and saved'), finding('Blank name accepted by API'), finding('Name of 10 characters rejected'), finding('Name of 11 characters rejected')]);
  assert.deepEqual(groups.map((g) => g.count), [2, 1, 1]);
});

test('empty or withdrawn reports are removed, real ones mentioning a placeholder field are kept', () => {
  assert.equal(isNoise(finding('Something', { expected: 'placeholder', actual: 'placeholder' })), true);
  assert.equal(isNoise(finding('Placeholder finding to be removed')), true);
  assert.equal(isNoise(finding('Count is 1', { actual: 'It matches. (No defect found here; this entry should be discarded.)' })), true);
  assert.equal(isNoise(finding('Search placeholder text is missing')), false);
});

const report = (findings) => ({ run: { explore: { ended: 'finished', findings } } });
const result = (title, v, proof) => ({ title, titles: [title], count: 1, verdict: v, proof, reason: 'no usable check' });

test('the report never says the app is fine, and shows everything even without proof results', () => {
  const findings = [finding('A'), finding('B'), finding('C')];
  const md = toMarkdown(buildReport(report(findings), { results: [result('A', 'confirmed', check('confirmed')), result('B', 'notSeen', check('asExpected')), result('C', 'unproven')] }));
  assert.match(md, /\*\*1 problem confirmed by code\*\*[\s\S]*Not proven \(1\)[\s\S]*Not seen again \(1\)[\s\S]*Checked that it is accepted/);
  assert.doesNotMatch(md, /behaved correctly/);
  assert.match(toMarkdown(buildReport(report([finding('Long name refused')]))), /Not proven \(1\)/);
});

test('a problem the old version has too is kept apart but never hidden', () => {
  const at = (is) => ({ ...check('confirmed'), old: { is } });
  const paths = (p, is) => ({ ...at(is), recipe: recipe({ steps: [post({}, p)] }) });
  const r = buildReport(report([]), { comparedWithOld: true, results: [result('A', 'confirmed', paths('/api/a', 'different')), result('B', 'confirmed', paths('/api/b', 'same')), result('C', 'confirmed', paths('/api/c', 'notPossible')), result('D', 'confirmed', paths('/api/a', 'same'))] });
  assert.deepEqual([r.confirmed.map((b) => b.title), r.alsoBefore.map((b) => b.title)], [['A', 'C'], ['B', 'D']]);
  assert.match(toMarkdown(r), /4 problems confirmed by code: 2 new, 2 also in the old version[\s\S]*Also in the old version \(2\)[\s\S]*the work is not finished/);
});

test('one bug under several criteria, lengths and users is one entry; different bugs stay apart', () => {
  const step = (name, asUser = 'a', method = 'POST', path = '/api/items') => ({ do: 'api', method, path, asUser, ...(name === undefined ? {} : { body: { name } }) });
  const proof = (title, criterion, steps, is) => result(title, 'confirmed', check('confirmed', { criterion, steps, expected: { is } }));
  const padded = (length) => ({ length, spacesBefore: 2, spacesAfter: 2 });
  const count = (results) => buildReport(report([]), { results }).confirmed.length;
  const same = [proof('Padded 120 rejected', 1, [step(padded(120))], 'accepted'), proof('Padded name refused', 4, [step(padded(118), 'b')], 'accepted')];
  assert.equal(count(same), 1);
  const different = [
    proof('Blank name accepted', 3, [step({ char: ' ', length: 3 })], 'refused'),
    proof('Padded too long name accepted', 2, [step(padded(121))], 'refused'),
    proof('Long name accepted', 2, [step({ length: 121 })], 'refused'),
    proof('Anyone can delete', 2, [step('x'), step(undefined, 'b', 'DELETE', '/api/items/{id}')], 'refused'),
    proof('Anyone can rename', 2, [step('x'), step('y', 'b', 'PATCH', '/api/items/{id}')], 'refused'),
  ];
  assert.equal(count([...same, ...different]), 6);
});

test('parts that stopped early are shown', () => {
  const r = report([]);
  r.run.explore.steps = [{ title: 'Basics', status: 'passed' }, { title: 'Long padding', status: 'exhausted' }];
  assert.match(toMarkdown(buildReport(r, { results: [] })), /Not fully tested \(1\)[\s\S]*Long padding \(too many actions\)/);
});

// ---- A small app like a real one: sign-in with a password and a token, own ids, rows without list items. ----

const realApp = async (t) => {
  const sessions = new Map();
  let tasks = [];
  const site = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const url = new URL(req.url, 'http://x');
    const user = sessions.get(/sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1]);
    const send = (status, body) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(body)));
    if (url.pathname === '/api/login') {
      const { email, password } = JSON.parse(raw);
      if (password !== 'secret-1') return send(401, {});
      const sid = `s${sessions.size}`;
      sessions.set(sid, email);
      res.setHeader('set-cookie', [`sid=${sid}; HttpOnly; Path=/`]);
      return send(200, {});
    }
    if (url.pathname.startsWith('/api/') && !user) return send(401, {});
    if (url.pathname === '/api/token') return send(200, { token: 'tok' });
    if (req.method !== 'GET' && req.headers['x-token'] !== 'tok') return send(403, {});
    if (url.pathname === '/api/tasks' && req.method === 'POST') {
      const task = { id: tasks.length + 1, uid: `u-${tasks.length + 1}`, ...JSON.parse(raw) };
      tasks.push(task);
      return send(201, task);
    }
    if (url.pathname === '/api/tasks') return send(200, { total: tasks.length, tasks });
    if (url.pathname.startsWith('/api/')) return send(404, {});
    res.setHeader('content-type', 'text/html');
    const shown = tasks.filter((x) => url.pathname === '/' || url.pathname === `/task/${x.uid}`);
    res.end(`<main><p>Signed in as ${user ?? 'nobody'}</p><input placeholder="Quick add" onkeydown="if (event.key === 'Enter') document.querySelector('#msg').textContent = 'Added ' + this.value">
      <p id="msg"></p><a href="/about">About (2)</a><div role="option" onclick="document.querySelector('#msg').textContent = 'Picked'">Home area</div>
      ${shown.map((x) => `<div class="row"><div role="button"><b>${x.name}</b> <i title="Owner ${x.owner ?? 'Unknown'}">o</i><button>Mark</button></div></div>`).join('')}</main>`);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  t.after(() => site.close());
  const dir = mkdtempSync(join(tmpdir(), 'ticketcheck-'));
  t.after(() => rmSync(dir, { recursive: true }));
  process.env.TEST_PASSWORD = 'secret-1';
  writeFileSync(join(dir, 'app.json'), JSON.stringify({
    appUrl: `http://127.0.0.1:${site.address().port}`,
    users: { a: { email: 'a@example.com', password: '$TEST_PASSWORD' }, b: { email: 'b@example.com', password: 'wrong' } },
    usersHelp: 'a and b',
    signIn: { path: '/api/login', body: { email: '{email}', password: '{password}' }, token: { path: '/api/token', field: 'token', header: 'x-token' } },
    rows: '.row',
    ignoreInRows: 'button',
    start: ['{settings}/start.mjs', '{dir}', '{port}'],
  }));
  return { ...loadApp(join(dir, 'app.json')), patience: 500, ticket: 'Every task shows its owner. Blocked tasks say "Blocked".', reset: () => (tasks = []) };
};

test('an app with a password, a token and its own ids', async (t) => {
  const real = await realApp(t);
  const options = { signIn: !!real.pageCookies };
  const task = (name, saveAs) => ({ do: 'api', method: 'POST', path: '/api/tasks', asUser: 'a', body: { name }, saveAs });
  const signIn = { do: 'signIn', asUser: 'a' };
  const check = async (steps, expected) => {
    real.reset();
    const parsed = recipeSchema(real.users, options).parse({ criterion: 1, steps, expected });
    const r = await prove(real, 'A task is wrong', parsed);
    return `${r.verdict}: ${r.verdict === 'invalid' ? r.reason : r.replays[0].saw}`;
  };
  // Another page of the app, found by the id from an API answer; a row that is not a list item.
  const open = { do: 'open', path: '/task/{t.uid}' };
  assert.match(await check([task('First', 't'), signIn, open], { is: 'listed', text: 'First' }), /^asExpected/);
  assert.match(await check([task('First', 't'), signIn, open], { is: 'listed', text: 'Blocked', inRow: 'First' }), /^confirmed: a row with "First" does not contain "Blocked"/);
  // Tooltips count, names of buttons in a row do not.
  assert.match(await check([task('First', 't'), signIn, open], { is: 'notShown', text: 'Owner Unknown' }), /^confirmed: the page shows "Owner Unknown"/);
  assert.match(await check([task('First', 't'), signIn, open], { is: 'notListed', text: 'Mark' }), /^asExpected/);
  // A word that is only on a button, or a row that is not on this page, is not a bug.
  assert.match(await check([task('First', 't'), signIn, open], { is: 'listed', text: 'Mark', inRow: 'First' }), /^invalid: .*only in a button/);
  assert.match(await check([task('First', 't'), signIn, { do: 'open', path: '/about' }], { is: 'listed', text: 'Blocked', inRow: 'First' }), /^invalid: no row on this page/);
  // Keys, links and menu options.
  const type = { do: 'fill', label: 'Quick add', text: 'milk' };
  assert.match(await check([signIn, type, { do: 'press', key: 'Enter' }], { is: 'shown', text: 'Added milk' }), /^asExpected/);
  assert.match(await check([signIn, { do: 'click', button: 'Home area' }], { is: 'shown', text: 'Picked' }), /^asExpected/);
  assert.match(await check([signIn, { do: 'click', button: 'About' }], { is: 'shown', text: 'a@example.com' }), /^asExpected/);
  // Guessed wording, an unknown name and another website prove nothing.
  assert.match(await check([signIn], { is: 'shown', text: 'No such words' }), /^invalid: .*wrong wording/);
  assert.match(await check([signIn, { do: 'open', path: '/task/{x.uid}' }], { is: 'shown', text: 'First' }), /^invalid: .*no earlier api step has saveAs "x"/);
  assert.match(await check([task('First', 't'), signIn, { do: 'open', path: '/task/{t.key}' }], { is: 'shown', text: 'First' }), /^invalid: .*It has: id, uid, name/);
  assert.equal(recipeSchema(real.users, options).safeParse({ criterion: 1, steps: [{ do: 'open', path: '//evil.example' }], expected: { is: 'shown', text: 'x' } }).success, false);
  assert.equal(recipeSchema(real.users).safeParse({ criterion: 1, steps: [signIn], expected: { is: 'shown', text: 'x' } }).success, false);
  // A user who cannot sign in is never a bug.
  assert.match(await check([{ do: 'signIn', asUser: 'b' }], { is: 'shown', text: 'Blocked' }), /^invalid: the test user could not sign in/);
});

test('saved answers fill paths, bodies and texts', () => {
  const saved = { p: { id: 4, uid: 'a/b', area: { name: 'Home' } } };
  assert.deepEqual(fillStep({ do: 'api', path: '/api/x/{p.uid}', body: { project_id: '{p.id}', note: 'in {p.area.name}', n: 1 } }, saved), { do: 'api', path: '/api/x/a%2Fb', body: { project_id: 4, note: 'in Home', n: 1 } });
  assert.deepEqual(fillStep({ do: 'fill', label: 'X', text: '{p.id}' }, saved), { do: 'fill', label: 'X', text: '4' });
  assert.deepEqual(fillStep({ do: 'api', path: '/api/x/{id}', body: { t: '{not a name}' } }, saved), { do: 'api', path: '/api/x/{id}', body: { t: '{not a name}' } });
});

test('answers for the AI are short but say what was left out', () => {
  assert.equal(compactJson('{"a":1,"b":null,"c":[],"d":false,"e":0}'), '{"a":1,"d":false,"e":0}\n(fields that are null, "", [] or {} are left out)');
  assert.equal(compactJson('oops'), 'oops');
  const page = (number, middle) => ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', number, 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', ...middle].join('\n');
  const same = '(6 lines here are the same as in the last full page text above)';
  assert.equal(newPart(undefined, page('1', ['x'])), page('1', ['x']));
  assert.equal(newPart(page('1', ['x']), page('2', ['y', 'x'])), [same, '2', same, 'y', 'x'].join('\n'));
});

test('a page text is only shortened when the AI can still see the full one', async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: `<body>${[1, 2, 3, 4, 5, 6, 7].map((n) => `<h2>Menu ${n}</h2>`).join('')}<button>Go</button></body>` }));
    await page.goto(env.appUrl);
    const { tryOnPage } = proofTools({ ...env, users: ['a'], usersHelp: 'a user' }, () => page);
    const call = (messages) => (tryOnPage.execute ?? tryOnPage.tool.execute)({ steps: [{ do: 'click', button: 'Go' }] }, { messages });
    const first = await call([]);
    assert.match(first, /Menu 7/);
    const seen = [{ role: 'tool', content: [{ type: 'tool-result', output: { type: 'text', value: first } }] }];
    assert.match(await call(seen), /same as in the last full page text/);
    // A new step starts without earlier answers.
    assert.match(await call([]), /Menu 7/);
  } finally {
    await browser.close();
  }
});

test('calls the app accepted are passed on without ids', () => {
  const turns = [
    { calls: ['apiRequest({"method":"POST","path":"/api/task/ab12cd34ef56/links","asUser":"a","body":{"wrong":1}})', 'apiRequest({"method":"POST","path":"/api/task/ab12cd34ef56/links","asUser":"a","body":{"target":"x"}})'], outcome: '[apiRequest] HTTP 400\nno\n[apiRequest] HTTP 201\nok' },
    { calls: ['apiRequest({"method":"DELETE","path":"/api/links/7","asUser":"a"})'], outcome: '[apiRequest] HTTP 204\n' },
    { calls: ['apiRequest({"method":"POST","path":"/api/cut'], outcome: '[apiRequest] HTTP 201' },
  ];
  assert.deepEqual(acceptedCalls({ run: { results: [{ attempts: [{ steps: [{ turns }] }] }] } }), ['POST /api/task/{uid}/links with {"target":"x"}', 'DELETE /api/links/{id}']);
});

test('only the ticket part of the goal is used as the ticket', () => {
  assert.equal(ticketOf('Use at most 60 characters.\n=== TICKET ===\nAcceptance criteria:\n1. Names work'), 'Acceptance criteria:\n1. Names work');
});
