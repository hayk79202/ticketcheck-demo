// Bug proof: the AI writes the steps and what a CORRECT app does; this code (no AI) runs them and looks.
// A bug is CONFIRMED only when every step works and the app does not do the correct thing, in every replay.
// The AI never describes the wrong result: code reports what it saw. A broken recipe is never a bug.
import { z } from 'zod';
import { describeText, makeText, recipeInputs, shorten } from './text.mjs';

export const REPLAYS = 2;
const UI_TIMEOUT = 5_000;

// ---- What the AI may send. ----

export const textSchema = z.union([
  z.string().max(60).describe('Short literal text, at most 60 characters. Longer text must use the object form.'),
  z
    .object({
      char: z.string().length(1).default('a').describe('Character to repeat; use " " for whitespace-only text'),
      length: z.number().int().min(0).max(10_000).describe('Exact number of repeated characters, without the spaces around them'),
      spacesBefore: z.number().int().min(0).max(1000).default(0),
      spacesAfter: z.number().int().min(0).max(1000).default(0),
    })
    .describe('Text of an exact length, built and counted by code'),
  z.object({ daysFromToday: z.number().int().min(-4000).max(4000) }).strict().describe('A date as YYYY-MM-DD: 0 is today, -1 yesterday, 1 tomorrow'),
]);

export const bodySchema = z.record(z.string(), z.union([textSchema, z.number(), z.boolean(), z.null(), z.array(z.union([z.string().max(60), z.number()])).max(20)]));

export function makeBody(spec) {
  if (!spec) return { body: undefined, measured: [] };
  const body = {};
  const measured = [];
  for (const [key, value] of Object.entries(spec)) {
    const isText = typeof value === 'string' || (value !== null && typeof value === 'object' && !Array.isArray(value));
    body[key] = isText ? makeText(value) : value;
    if (isText) measured.push(`${key}: ${describeText(body[key])}`);
  }
  return { body, measured };
}

// ---- API calls: this app's /api/ only. ----

export const methodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export const pathSchema = z.string().regex(/^\/api\/[A-Za-z0-9/_?=&%.{}-]*$/, 'Must be an /api/ path of this app');

export async function callApi({ appUrl, headersFor }, { method, path, asUser, body }) {
  const base = new URL(appUrl);
  const url = new URL(path, base);
  if (url.origin !== base.origin || !url.pathname.startsWith('/api/')) throw new Error('Only /api/ paths of this app are allowed');
  const made = makeBody(body);
  const res = await fetch(url, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: { ...(await headersFor(appUrl, asUser)), ...(made.body ? { 'content-type': 'application/json' } : {}) },
    body: made.body ? JSON.stringify(made.body) : undefined,
  });
  return { status: res.status, text: await res.text(), measured: made.measured };
}

// ---- The recipe. ----

/** An address inside this app, without its host. */
const pagePath = z.string().max(300).regex(/^\/(?![/\\])[^\s\\]*$/, 'Must be a path of this app, like /projects');

/** `signIn` adds the step for apps where code signs the test users in. */
export function stepsSchema(users, { signIn = false } = {}) {
  const asUser = z.enum(users);
  return z
    .array(
      z.discriminatedUnion('do', [
        z.object({ do: z.literal('api'), method: methodSchema, path: pathSchema.describe('{id} means the id returned by an earlier api step'), asUser, body: bodySchema.optional(), saveAs: z.string().regex(/^[a-z]\w{0,19}$/i).optional().describe('Remember the answer under this name. Later steps can use any of its fields in paths, bodies and texts, for example {task.uid}') }),
        ...(signIn ? [z.object({ do: z.literal('signIn'), asUser }).describe('Sign this test user in on the page and open the first page')] : []),
        z.object({ do: z.literal('open'), path: pagePath }).describe('Open a page of this app by its address. Opening the same page again reloads it'),
        z.object({ do: z.literal('press'), key: z.enum(['Enter', 'Escape', 'Tab', 'ArrowDown', 'ArrowUp']) }).describe('Press a key in the field that was used last'),
        z.object({ do: z.literal('select'), label: z.string(), option: z.string() }),
        z.object({ do: z.literal('fill'), label: z.string().describe('Label, placeholder or test id of the field'), text: textSchema }),
        z.object({
            do: z.literal('toggle'),
            inRow: z.string().min(1).optional().describe('Text of the list row whose checkbox to click'),
            label: z.string().min(1).optional().describe('Or: label of a checkbox outside the list'),
          }),
        z.object({
          do: z.literal('click'),
          button: z.string().describe('Exact visible name of a button, link, tab or menu option'),
          inRow: z.string().min(1).optional().describe('Text of the list row that holds the button'),
          promptText: textSchema.optional().describe('Answer for a browser prompt this click opens; any text confirms a yes/no question'),
        }),
      ]),
    )
    .min(1)
    .max(12);
}

const ROW = z.string().min(1).max(60).optional().describe('Look only at list rows that contain this text, for example the title of the task. Use it whenever other rows may contain the same text');

const EXPECTED = z
  .discriminatedUnion('is', [
    z.object({ is: z.literal('accepted') }).describe('API: success (2xx). Page: the last click adds a row to the list.'),
    z.object({ is: z.literal('refused'), status: z.number().int().min(400).max(499).optional().describe('Only when the ticket names the number') }).describe('API: an error (4xx). Page: the last click adds no row.'),
    z.object({ is: z.literal('listed'), text: textSchema, inRow: ROW }).describe('After the last step the list (page, or a GET api step) contains this text'),
    z.object({ is: z.literal('notListed'), text: textSchema, inRow: ROW }).describe('After the last step the list (page, or a GET api step) does not contain this text'),
    z.object({ is: z.literal('message'), text: z.string().min(1).max(200) }).describe('The page shows this message, word for word from the ticket'),
    z.object({ is: z.literal('shown'), text: textSchema }).describe('After the last step this text is visible anywhere on the page, also as a tooltip or in a field'),
    z.object({ is: z.literal('notShown'), text: textSchema }).describe('After the last step this text is nowhere on the page'),
    z.object({ is: z.literal('counter'), label: z.string().min(1), change: z.number().int() }).describe('The number after this label changes by exactly this much in the last step, for example -1; 0 means it stays the same'),
  ])
  .describe('What a CORRECT app does after the last step, according to the ticket. Never the wrong result you saw.');

export function recipeSchema(users, options) {
  return z.object({
    criterion: z.number().int().min(1).max(20).nullable().describe('Number of the acceptance criterion this is about, or null'),
    steps: stepsSchema(users, options).describe('All steps from a fresh page. The last step is the one that shows the bug. Create your own data; do not rely on earlier tests.'),
    expected: EXPECTED,
  });
}

/** Text lengths the title talks about ("119-char title"). Quoted app messages are not claims. */
const claimedLengths = (title) =>
  [...title.replace(/"[^"]*"/g, ' ').matchAll(/(\d+)(?:\s+\w+)?[\s-]*(?:char|letter|space)/gi)].map((m) => Number(m[1]));

const inTicket = (env, text) => (env.ticket ?? '').toLowerCase().includes(String(text).toLowerCase());

/** Problems that make a recipe unable to prove anything. Returns a message for the AI, or null. */
export function recipeProblem(env, title, { steps, expected }) {
  const last = steps.at(-1);
  const onApi = last.do === 'api';
  if (expected.is === 'listed' || expected.is === 'notListed') {
    if (onApi && last.method !== 'GET') return 'To check a list through the API, the last step must be a GET.';
    if (!makeText(expected.text).trim()) return 'Give a text that is not blank.';
  }
  if ((expected.is === 'shown' || expected.is === 'notShown') && !makeText(expected.text).trim()) return 'Give a text that is not blank.';
  if (['message', 'counter', 'shown', 'notShown'].includes(expected.is) && onApi) return `"${expected.is}" can only be checked on the page, so the last step must be on the page.`;
  // Only wording from the ticket is a requirement. Anything else is a guess about the app's texts.
  if (expected.is === 'message' && !inTicket(env, expected.text)) return 'The ticket does not contain this message. Use "refused" to check that nothing was saved, or "counter" for a number.';
  if ((expected.is === 'accepted' || expected.is === 'refused') && !onApi && (!['click', 'press'].includes(last.do) || last.promptText !== undefined || !steps.some((s) => s.do === 'fill'))) {
    return 'On the page, "accepted" and "refused" are for filling in a form and clicking the button that adds the item. For other actions use "listed", "notListed", "shown" or "counter".';
  }
  // A right answer about a 121-character text must not "confirm" a claim about 120 characters.
  const claimed = claimedLengths(title);
  const slack = /\b(over|above|more than|longer than|under|below|less than|shorter than|exceed\w*)\b/i.test(title) ? 1 : 0;
  const sent = recipeInputs({ steps }).flatMap(({ text: t }) => [t.length, t.trim().length, t.length - t.trim().length]);
  if (claimed.length && !claimed.some((n) => sent.some((l) => Math.abs(l - n) <= slack))) {
    return `The report is about ${claimed.join(' and ')} characters, but the texts sent have other lengths.`;
  }
  return null;
}

// ---- Replay. ----

const SAVE_DELAY = 1_500;

/** What the page shows, as short text with long runs counted by code. */
const describePage = async (page) => {
  // Fields nobody can name by label are named by their test id.
  const nameless = await page.locator('input[data-testid]:visible, textarea[data-testid]:visible').evaluateAll((fields) => fields.filter((f) => !f.labels?.length && !f.ariaLabel && !f.placeholder).map((f) => f.dataset.testid));
  const note = nameless.length ? `Fields without a label, use these names: ${nameless.slice(0, 10).join(', ')}\n` : '';
  // Lines that only say "here is a box" or where a link goes cost tokens and say nothing.
  const lines = (await page.locator('body').ariaSnapshot({ timeout: 2_000 })).split('\n').filter((line) => !/^\s*- (\/url: .*|(list|listitem|img|paragraph|button|separator|group|generic)( ".*separator.*")?:?)$/.test(line));
  const all = shorten(lines.map((line) => line.replace(/^\s+/, (space) => ' '.repeat(Math.min(space.length / 2, 4)))).join('\n'));
  return note + (all.length > 5_000 ? `${all.slice(0, 5_000)}\n(the page is longer)` : all);
};

/**
 * Runs the steps in a fresh browser, or on `livePage` when given: that page stays open and keeps its state.
 * `beforeLast` and `finish` get the helpers to look at the page.
 */
async function runSteps(env, plan, launchBrowser, beforeLast, finish, livePage) {
  const saved = {};
  const steps = [...plan];
  let browser;
  let page;
  let id;
  let last;
  const unknown = new Set(); // fields we sent that the API's answer does not have
  const log = [];
  const rowsOf = () => (env.rows ? page.locator(env.rows) : page.getByRole('listitem')).filter({ visible: true });
  const rows = () => rowsOf().count();
  // Names of buttons and menu options are not information about the item ("Mark important").
  const rowTexts = () =>
    rowsOf().evaluateAll(
      (rows, ignore) =>
        rows.map((row) => {
          const copy = row.cloneNode(true);
          // In some apps the whole row is one big button: that is the item itself, not an action.
          const all = copy.textContent.trim().length;
          if (ignore) copy.querySelectorAll(ignore).forEach((el) => (el.tagName === 'BUTTON' || el.tagName === 'SELECT' || el.textContent.trim().length <= all / 2) && el.remove());
          // Tooltips and text fields also show information.
          const tips = [...copy.querySelectorAll('[title]')].map((el) => el.getAttribute('title'));
          const fields = [...row.querySelectorAll('input:not([type]), input[type=text], textarea')].map((el) => el.value);
          return [copy.textContent ?? '', ...tips, ...fields].join(' ');
        }),
      env.ignoreInRows ?? 'button, [role=button], select',
    );
  const fullTexts = () => rowsOf().allTextContents();
  /** Texts of the buttons inside the rows that contain `inRow`. */
  const buttonTexts = (inRow) => (inRow ? rowsOf().filter({ hasText: inRow }) : rowsOf()).locator(env.ignoreInRows ?? 'button, [role=button], select').allTextContents();
  // A control is found by the name a person sees, whatever kind it is.
  const control = async (scope, name) => {
    const roles = ['button', 'link', 'menuitem', 'option', 'tab', 'switch', 'radio'];
    const named = (as) => roles.map((role) => scope.getByRole(role, as).filter({ visible: true }));
    // "Tasks" also finds "Tasks (3)": the number depends on the data.
    const counted = new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(\\(\\s*\\d+\\s*\\)|\\d+)\\s*$`);
    const kinds = [...named({ name, exact: true }), ...named({ name: counted })];
    const any = kinds.reduce((a, b) => a.or(b));
    await any.first().waitFor({ timeout: UI_TIMEOUT }).catch(() => {});
    for (const kind of kinds) if (await kind.count()) return kind;
    const text = scope.getByText(name, { exact: true }).filter({ visible: true });
    if (await text.count()) return text;
    throw new Error(`there is no button, link or option named ${quote(name)} here`);
  };
  const field = async (label) => {
    const kinds = [page.getByLabel(label, { exact: true }), page.getByPlaceholder(label, { exact: true }), page.getByRole('textbox', { name: label, exact: true }), page.getByTestId(label)].map((f) => f.filter({ visible: true }));
    await kinds.reduce((a, b) => a.or(b)).first().waitFor({ timeout: UI_TIMEOUT }).catch(() => {});
    for (const kind of kinds) if (await kind.count()) return kind;
    throw new Error(`there is no field named ${quote(label)} on the page`);
  };
  // Playwright's 'networkidle' only covers the first page load, so count the page's own requests instead.
  const open = new Set();
  const settle = async () => {
    const until = Date.now() + UI_TIMEOUT;
    for (let quiet = 0; quiet < 4; quiet = open.size ? 0 : quiet + 1) {
      if (Date.now() > until) throw new Error('the page never stopped loading');
      await page.waitForTimeout(50);
    }
  };
  // Connections that stay open on purpose do not mean the page is still loading.
  const onRequest = (q) => !['eventsource', 'websocket', 'media', 'ping'].includes(q.resourceType()) && open.add(q);
  const onDone = (q) => open.delete(q);
  const watch = () => {
    page.on('request', onRequest);
    for (const done of ['requestfinished', 'requestfailed']) page.on(done, onDone);
  };
  const openPage = async () => {
    if (livePage) {
      page = livePage;
      return watch();
    }
    browser = await launchBrowser();
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const origin = new URL(env.appUrl).origin;
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    page = await context.newPage();
    page.setDefaultTimeout(UI_TIMEOUT);
    watch();
    // With a sign-in by code the first page is opened by that step.
    if (steps[0]?.do !== 'signIn') await go('/');
  };
  const go = async (path) => {
    const url = new URL(path, env.appUrl);
    if (url.origin !== new URL(env.appUrl).origin) throw new Error('only pages of this app can be opened');
    await page.goto(url.href, { waitUntil: 'networkidle', timeout: 20_000 });
  };
  try {
    if (!steps.length) await openPage();
    for (const [i, planned] of plan.entries()) {
      const step = (steps[i] = fillStep(planned, saved));
      // Some apps save a moment after the click. A person does not leave the page that fast.
      if (page && !livePage && ['api', 'open', 'signIn'].includes(step.do) && ['click', 'toggle', 'press', 'select'].includes(steps[i - 1]?.do)) {
        await page.waitForTimeout(SAVE_DELAY);
        await settle();
      }
      if (step.do === 'api') {
        if (step.path.includes('{id}') && id === undefined) throw new Error('{id} was used before an api step returned an id');
        const path = step.path.replaceAll('{id}', encodeURIComponent(String(id)));
        last = await callApi(env, { ...step, path });
        log.push(`${step.method} ${path} as ${step.asUser} -> HTTP ${last.status}${last.measured.length ? ` (${last.measured.join('; ')})` : ''}`);
        unknownFields(step.body, last).forEach((name) => unknown.add(name));
        // A failed preparation step means the last step tests nothing.
        if (i < steps.length - 1 && last.status >= 400) throw new Error(`preparation step ${i + 1} failed with HTTP ${last.status}${last.text ? `: ${last.text.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`);
        try {
          const answer = JSON.parse(last.text);
          id = answer?.id ?? id;
          if (step.saveAs) saved[step.saveAs] = answer;
        } catch {
          // no JSON body
        }
        continue;
      }
      if (!page) await openPage();
      if (i === steps.length - 1) {
        await settle();
        await beforeLast({ page, rows, rowTexts });
      }
      const scope = step.inRow ? rowsOf().filter({ hasText: step.inRow }) : page;
      if (step.inRow) {
        await scope.first().waitFor({ timeout: UI_TIMEOUT });
        const found = await scope.count();
        if (found > 1) throw new Error(`${found} rows contain ${quote(step.inRow)}. Use text that only one row has`);
      }
      if (step.do === 'signIn') {
        await page.context().clearCookies();
        await page.context().addCookies(await env.pageCookies(env.appUrl, step.asUser));
        // Nothing of the user before may stay in the browser.
        if (page.url().startsWith(new URL(env.appUrl).origin)) await page.evaluate(() => (localStorage.clear(), sessionStorage.clear()));
        await go('/');
        log.push(`sign in as ${step.asUser}`);
      } else if (step.do === 'open') {
        await go(step.path);
        log.push(`open ${step.path}`);
      } else if (step.do === 'press') {
        await page.keyboard.press(step.key);
        await settle();
        log.push(`press ${step.key}`);
      } else if (step.do === 'select') {
        await page.getByLabel(step.label, { exact: true }).selectOption({ label: step.option }, { timeout: UI_TIMEOUT });
        log.push(`select "${step.option}" in "${step.label}"`);
      } else if (step.do === 'fill') {
        const text = makeText(step.text);
        await (await field(step.label)).fill(text, { timeout: UI_TIMEOUT });
        log.push(`fill "${step.label}" with ${describeText(text)}`);
      } else if (step.do === 'toggle') {
        if (!step.inRow === !step.label) throw new Error('toggle needs either inRow or label');
        await (step.inRow ? scope.getByRole('checkbox') : page.getByRole('checkbox', { name: step.label, exact: true })).click({ timeout: UI_TIMEOUT });
        log.push(`toggle the checkbox "${(step.inRow ?? step.label).slice(0, 40)}"`);
      } else {
        const answer = step.promptText === undefined ? undefined : makeText(step.promptText);
        let prompted = false;
        const onDialog = (dialog) => {
          prompted = true;
          log.push(`the browser asked: "${dialog.message().slice(0, 100)}"`);
          return answer === undefined ? dialog.dismiss() : dialog.accept(answer);
        };
        // On the live page the test engine also answers prompts; during this click only we may.
        const others = [page, page.context()].map((target) => [target, target.listeners('dialog')]);
        others.forEach(([target]) => target.removeAllListeners('dialog'));
        page.on('dialog', onDialog);
        try {
          await (await control(scope, step.button)).click({ timeout: UI_TIMEOUT });
          await settle();
        } finally {
          page.off('dialog', onDialog);
          others.forEach(([target, listeners]) => listeners.forEach((listener) => target.on('dialog', listener)));
        }
        // Cancelling a question is not what a user does who wants the action.
        if (answer === undefined && prompted && !livePage) throw new Error(`"${step.button}" asked a question. Answer it with promptText (any text also confirms a yes/no question)`);
        if (answer !== undefined && !prompted) throw new Error(`"${step.button}" opened no prompt`);
        log.push(`click "${step.button}"${answer === undefined ? '' : ` and answer the prompt with ${describeText(answer)}`}`);
      }
      if (i < steps.length - 1) {
        await settle();
        // A refused preparation step means the last step tests something else.
        if (!livePage && step.do === 'click') {
          const alert = (await page.getByRole('alert').allInnerTexts()).find((t) => t.trim());
          if (alert) throw new Error(`preparation step ${i + 1} was refused: the page shows ${quote(alert)}`);
        }
      }
    }
    if (page) await settle();
    return { ...(await finish({ page: steps.at(-1)?.do === 'api' ? undefined : page, last, rows, rowTexts, fullTexts, buttonTexts, lastStep: steps.at(-1) })), log, unknown: [...unknown] };
  } catch (error) {
    const shows = page ? await describePage(page).catch(() => undefined) : undefined;
    return { error: String(error?.message ?? error).split('\n')[0].slice(0, 260), log, shows };
  } finally {
    if (livePage && page) {
      page.off('request', onRequest);
      for (const done of ['requestfinished', 'requestfailed']) page.off(done, onDone);
    }
    await browser?.close();
  }
}

/**
 * Puts values of earlier API answers into a step: {task.uid} in paths and texts.
 * A body value that is only a reference keeps its type, so {project.id} stays a number.
 */
export function fillStep(step, saved) {
  const REF = /\{([a-z]\w*)((?:\.\w+)+)\}/gi;
  const look = (whole, name, path) => {
    if (!Object.hasOwn(saved, name)) throw new Error(`${whole} was used, but no earlier api step has saveAs "${name}"`);
    const value = path.slice(1).split('.').reduce((at, key) => (at !== null && typeof at === 'object' && Object.hasOwn(at, key) ? at[key] : undefined), saved[name]);
    if (value === undefined || value === null || typeof value === 'object') throw new Error(`the saved answer "${name}" has no simple value at "${path.slice(1)}". It has: ${Object.keys(saved[name] ?? {}).slice(0, 30).join(', ')}`);
    return value;
  };
  const fill = (value, inPath) => {
    if (typeof value !== 'string') return Array.isArray(value) ? value.map((v) => fill(v)) : value;
    const only = [...value.matchAll(REF)];
    if (!inPath && only.length === 1 && only[0][0] === value) return look(...only[0]);
    return value.replace(REF, (whole, name, path) => (inPath ? encodeURIComponent(look(whole, name, path)) : look(whole, name, path)));
  };
  return Object.fromEntries(Object.entries(step).map(([key, value]) => {
    if (key === 'body' && value) return [key, Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]))];
    const filled = fill(value, key === 'path');
    return [key, typeof value === 'string' ? String(filled) : filled];
  }));
}

/** Visible text of the page, plus tooltips and what is typed in fields. Capital letters do not matter: styling changes them. */
const pageHas = (page, text) =>
  page.evaluate((wanted) => {
    const seen = (el) => el.checkVisibility({ visibilityProperty: true });
    const all = [document.body.innerText, ...[...document.querySelectorAll('[title]')].filter(seen).map((el) => el.getAttribute('title')), ...[...document.querySelectorAll('input:not([type=password]), textarea')].filter(seen).map((el) => el.value)];
    return all.some((t) => t.toLowerCase().includes(wanted.toLowerCase()));
  }, text);

const quote = (text) => `"${shorten(text).slice(0, 100)}"`;

/** Runs the steps once. Returns { met, saw } or { error } when the run proves nothing. */
async function replayOnce(env, recipe, launchBrowser) {
  const { steps, expected } = recipe;
  const sent = recipeInputs({ steps }).map((i) => i.text.trim());
  const wanted = expected.text === undefined ? undefined : makeText(expected.text).trim();
  const before = {};
  // With inRow, one row must contain both texts; the same text in another row does not count.
  const matches = (row) => row.includes(wanted) && (!expected.inRow || row.includes(expected.inRow));
  const where = expected.inRow ? `a row with ${quote(expected.inRow)}` : 'the list';
  const saying = (has) => `${where} ${has ? 'contains' : 'does not contain'} ${quote(wanted)}`;
  const readCounter = async (page) => {
    const text = await page.locator('body').innerText();
    const at = text.indexOf(expected.label);
    const number = at === -1 ? null : text.slice(at + expected.label.length).match(/^\D{0,5}(\d+)/);
    return number ? Number(number[1]) : undefined;
  };
  const beforeLast = async ({ page, rows, rowTexts }) => {
    before.rows = await rows();
    const texts = await rowTexts();
    before.listed = wanted !== undefined && texts.some((t) => t.includes(wanted));
    before.match = wanted !== undefined && texts.some(matches);
    if (expected.is === 'shown') before.listed = await pageHas(page, wanted);
    if (expected.is === 'counter') {
      before.counter = await readCounter(page);
      if (before.counter === undefined) throw new Error(`no number after ${quote(expected.label)} on the page before the last step`);
    }
  };

  const judge = async ({ page, last, rows, rowTexts, fullTexts, buttonTexts, lastStep }) => {
    if (last && !page) {
      const ok = last.status >= 200 && last.status < 300;
      const saw = `HTTP ${last.status}`;
      // A missing item says nothing about the rule being tested.
      if (last.status === 404 && expected.status !== 404) return { problem: 'the API answered 404: the item may not exist any more. Create it in an earlier api step and use {id}' };
      // An API that answers 200 but drops a value neither accepted nor refused it.
      const dropped = ok && droppedField(lastStep.body, last.text);
      if (dropped) return { problem: `the API answered ${saw} but ignored "${dropped}": its answer shows another value. Test an action that really uses this value` };
      if (expected.is === 'accepted') return { met: ok, saw };
      if (expected.is === 'refused') {
        const exact = expected.status !== undefined && inTicket(env, expected.status);
        return { met: exact ? last.status === expected.status : last.status >= 400 && last.status < 500, saw };
      }
      if (!ok) return { problem: `the list request answered ${saw}` };
      const items = expected.inRow ? apiItems(last.text) : [unescape(last.text)];
      if (!items) return { problem: 'the API answer has no list of items, so inRow cannot be used here' };
      const has = items.some(matches);
      return { met: has === (expected.is === 'listed'), saw: saying(has) };
    }
    if (expected.is === 'message') {
      const shown = (await page.getByText(expected.text).filter({ visible: true }).count()) > 0;
      const alerts = (await page.getByRole('alert').allInnerTexts()).filter((t) => t.trim());
      return { met: shown, saw: shown ? 'the message is shown' : alerts.length ? `the page shows ${alerts.map(quote).join(', ')}` : 'no message is shown' };
    }
    if (expected.is === 'counter') {
      const now = await readCounter(page);
      if (now === undefined) return { met: false, saw: `${quote(expected.label)} has no number any more` };
      return { met: now - before.counter === expected.change, saw: `${quote(expected.label)} went from ${before.counter} to ${now}` };
    }
    if (expected.is === 'shown' || expected.is === 'notShown') {
      const has = await pageHas(page, wanted);
      return { met: has === (expected.is === 'shown'), saw: `the page ${has ? 'shows' : 'does not show'} ${quote(wanted)}` };
    }
    if (expected.is === 'listed' || expected.is === 'notListed') {
      const has = (await rowTexts()).some(matches);
      if (!has && expected.is === 'listed') {
        // Missing only counts when we really looked at the right place.
        // "Mark important" is an action; a button that begins with the text may be the item itself.
        if ((await buttonTexts(expected.inRow)).some((t) => t.trim().startsWith(wanted))) return { problem: `${quote(wanted)} is in the row, but only in a button or menu, so it is unclear what it means. Use "shown" or a step that tells them apart` };
        if (expected.inRow && !(await fullTexts()).some((t) => t.includes(expected.inRow))) return { problem: `no row on this page contains ${quote(expected.inRow)}. Open the page that lists it` };
      }
      return { met: has === (expected.is === 'listed'), saw: saying(has) };
    }
    const added = (await rows()) - before.rows;
    const alerts = (await page.getByRole('alert').allInnerTexts()).filter((t) => t.trim());
    return { met: expected.is === 'accepted' ? added > 0 : added <= 0, saw: `${added > 0 ? 'a row was added' : 'no row was added'}${alerts.length ? `, and the page shows ${alerts.map(quote).join(', ')}` : ''}` };
  };

  return runSteps(env, steps, launchBrowser, beforeLast, async (look) => {
    const { page, last } = look;
    let result = await judge(look);
    if (page) {
      // The page may still be drawing: give the correct result some time to appear, then look once more.
      const until = Date.now() + (env.patience ?? 4_000);
      while (Date.now() < until && !result.met) {
        await page.waitForTimeout(100);
        result = await judge(look);
      }
      await page.waitForTimeout(200);
      result = await judge(look);
    }
    if (result.problem) throw new Error(result.problem);
    if (!result.met && expected.is === 'shown' && !before.listed && !sent.some((t) => t.includes(wanted)) && !inTicket(env, wanted)) {
      throw new Error(`${quote(wanted)} is not in the ticket, not in your steps and was never on the page, so it may be the wrong wording`);
    }
    // "It is not listed" is only a bug when we know the item exists.
    if (!result.met && expected.is === 'listed') {
      const texts = page ? await look.rowTexts() : [unescape(last.text)];
      if (expected.inRow) {
        // The row must exist, and the text must be real wording: from the ticket, our own input, or another row.
        const rowKnown = texts.some((t) => t.includes(expected.inRow)) || sent.some((t) => t.includes(expected.inRow)) || (await existsInApi(env, look.lastStep, expected.inRow));
        if (!rowKnown) throw new Error(`no row with ${quote(expected.inRow)} was ever seen. Create it in an earlier step`);
        if (!before.listed && !sent.some((t) => t.includes(wanted)) && !inTicket(env, wanted) && !texts.some((t) => t.includes(wanted))) {
          throw new Error(`${quote(wanted)} is not in the ticket and no row shows it, so it may be the wrong wording. Use text exactly as the page or API shows it`);
        }
      } else if (!before.listed && !sent.includes(wanted) && !(await existsInApi(env, look.lastStep, wanted))) {
        throw new Error(`${quote(wanted)} was never seen in the list, so its absence proves nothing. Create it in an earlier step, or use inRow to check a text inside one row`);
      }
    }
    if (result.met && expected.is === 'listed' && before.match) result.note = `${quote(wanted)} was already in ${where} before the last step. If you meant a new or changed row, use inRow or a text that only that row has.`;
    return page ? { ...result, shows: await describePage(page) } : result;
  });
}

/** Name of a sent field that the answer shows with another value, or undefined. */
function droppedField(spec, text) {
  const { body } = makeBody(spec);
  if (!body) return undefined;
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (answer === null || typeof answer !== 'object') return undefined;
  const plain = (value) => String(value ?? '').trim();
  // A long text that was cut off was used, not ignored.
  const cut = (key) => plain(answer[key]).length >= 10 && plain(body[key]).startsWith(plain(answer[key]));
  // A date may come back with a time behind it.
  const dated = (key) => /^\d{4}-\d\d-\d\d$/.test(plain(body[key])) && plain(answer[key]).startsWith(plain(body[key]));
  return Object.keys(body).find((key) => key in answer && typeof (answer[key] ?? '') !== 'object' && plain(answer[key]) !== plain(body[key]) && !cut(key) && !dated(key));
}

/** Sent fields that a successful answer does not mention at all: this version may not know them. */
function unknownFields(spec, { status, text }) {
  if (!spec || status >= 400) return [];
  try {
    const answer = JSON.parse(text);
    return answer && typeof answer === 'object' && !Array.isArray(answer) ? Object.keys(spec).filter((key) => !(key in answer)) : [];
  } catch {
    return [];
  }
}

const unescape = (json) => json.replace(/\\(["\\/])/g, '$1');

/** The items of a list answer as text: the answer itself, or the first list inside it. */
function apiItems(text) {
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    return undefined;
  }
  // An answer without a list is one item.
  const list = Array.isArray(answer) ? answer : (Object.values(answer ?? {}).find(Array.isArray) ?? [answer]);
  return list.map((item) => unescape(JSON.stringify(item)));
}

/** For GET steps with a filter: is the item in the unfiltered list? */
async function existsInApi(env, last, wanted) {
  if (last.do !== 'api' || !last.path.includes('?')) return false;
  const all = await callApi(env, { ...last, path: last.path.split('?')[0] });
  return all.status < 300 && unescape(all.text).includes(wanted);
}

/** Runs steps once and says what happened. Judges nothing. With `livePage` it continues on that open page. */
export async function tryOnPage(env, steps, { launchBrowser = defaultBrowser, livePage } = {}) {
  if (steps.at(-1)?.do === 'api') return { error: 'The last step must be on the page. For API calls use apiRequest.', log: [] };
  let before = 0;
  return runSteps(
    env,
    steps,
    launchBrowser,
    async ({ rows }) => {
      before = await rows();
    },
    async ({ page, rows }) => {
      await page.waitForTimeout(200);
      return { rowsBefore: before, rowsAfter: await rows(), shows: await describePage(page) };
    },
    livePage,
  );
}

async function defaultBrowser() {
  const { chromium } = await import('playwright-core');
  return chromium.launch();
}

/** One replay on its own copy of the app (`openApp`), so nothing is left over from another check. */
async function replayFresh(env, openApp, recipe, launchBrowser) {
  if (!openApp) return replayOnce(env, recipe, launchBrowser);
  let app;
  try {
    app = await openApp();
    return await replayOnce({ ...env, appUrl: app.appUrl }, recipe, launchBrowser);
  } catch (error) {
    return { error: String(error?.message ?? error).split('\n')[0].slice(0, 200), log: [] };
  } finally {
    await app?.close();
  }
}

/**
 * Did the app already do this before the change? 'same' does not mean "not a bug":
 * when the ticket asks for the new behaviour, the old behaviour is exactly what is wrong.
 */
async function compareWithOld(env, recipe, launchBrowser, known) {
  const replay = await replayFresh(env, env.openOldApp, recipe, launchBrowser);
  if (replay.error) return { is: 'notPossible', reason: replay.error };
  // The old version ignored a field that the new one uses: the feature did not exist there.
  const missing = (replay.unknown ?? []).find((name) => !known.includes(name));
  if (missing) return { is: 'notPossible', reason: `the old version does not know "${missing}"` };
  return { is: replay.met ? 'different' : 'same', saw: replay.saw };
}

/** `title` is the reported claim; `recipe` is how the AI wants to check it. */
export async function prove(env, title, recipe, launchBrowser = defaultBrowser) {
  const problem = recipeProblem(env, title, recipe);
  if (problem) return { verdict: 'invalid', reason: problem, replays: [] };
  const replays = [];
  // Without separate copies the replays share one app, so they must take turns.
  if (env.openApp) replays.push(...(await Promise.all(Array.from({ length: REPLAYS }, () => replayFresh(env, env.openApp, recipe, launchBrowser)))));
  else for (let i = 0; i < REPLAYS; i++) replays.push(await replayOnce(env, recipe, launchBrowser));
  const broken = replays.find((r) => r.error);
  if (broken) return { verdict: 'invalid', reason: broken.error, replays: [broken] };
  const failed = replays.filter((r) => !r.met).length;
  if (failed === REPLAYS) {
    const old = env.openOldApp ? await compareWithOld(env, recipe, launchBrowser, replays[0].unknown ?? []) : undefined;
    return { verdict: 'confirmed', reason: `seen in ${REPLAYS} of ${REPLAYS} replays`, replays, ...(old ? { old } : {}) };
  }
  if (failed === 0) return { verdict: 'asExpected', reason: 'the app did what the recipe calls correct, in every replay', replays };
  return { verdict: 'unstable', reason: 'the problem appeared in only some replays', replays };
}
