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

const bodySchema = z.record(z.string(), z.union([textSchema, z.number(), z.boolean(), z.null()]));

export function makeBody(spec) {
  if (!spec) return { body: undefined, measured: [] };
  const body = {};
  const measured = [];
  for (const [key, value] of Object.entries(spec)) {
    const isText = typeof value === 'string' || (value !== null && typeof value === 'object');
    body[key] = isText ? makeText(value) : value;
    if (isText) measured.push(`${key}: ${describeText(body[key])}`);
  }
  return { body, measured };
}

// ---- API calls: this app's /api/ only. ----

export const methodSchema = z.enum(['GET', 'POST', 'PATCH', 'DELETE']);
export const pathSchema = z.string().regex(/^\/api\/[A-Za-z0-9/_?=&%.{}-]*$/, 'Must be an /api/ path of this app');

export async function callApi({ appUrl, cookieFor }, { method, path, asUser, body }) {
  const base = new URL(appUrl);
  const url = new URL(path, base);
  if (url.origin !== base.origin || !url.pathname.startsWith('/api/')) throw new Error('Only /api/ paths of this app are allowed');
  const made = makeBody(body);
  const res = await fetch(url, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: { cookie: cookieFor(asUser), ...(made.body ? { 'content-type': 'application/json' } : {}) },
    body: made.body ? JSON.stringify(made.body) : undefined,
  });
  return { status: res.status, text: await res.text(), measured: made.measured };
}

// ---- The recipe. ----

export function stepsSchema(users) {
  const asUser = z.enum(users);
  return z
    .array(
      z.discriminatedUnion('do', [
        z.object({ do: z.literal('api'), method: methodSchema, path: pathSchema.describe('{id} means the id returned by an earlier api step'), asUser, body: bodySchema.optional() }),
        z.object({ do: z.literal('select'), label: z.string(), option: z.string() }),
        z.object({ do: z.literal('fill'), label: z.string(), text: textSchema }),
        z.object({
            do: z.literal('toggle'),
            inRow: z.string().min(1).optional().describe('Text of the list row whose checkbox to click'),
            label: z.string().min(1).optional().describe('Or: label of a checkbox outside the list'),
          }),
        z.object({
          do: z.literal('click'),
          button: z.string(),
          inRow: z.string().min(1).optional().describe('Text of the list row that holds the button'),
          promptText: textSchema.optional().describe('Answer for a browser prompt this click opens; any text confirms a yes/no question'),
        }),
      ]),
    )
    .min(1)
    .max(8);
}

const EXPECTED = z
  .discriminatedUnion('is', [
    z.object({ is: z.literal('accepted') }).describe('API: success (2xx). Page: the last click adds a row to the list.'),
    z.object({ is: z.literal('refused'), status: z.number().int().min(400).max(499).optional().describe('Only when the ticket names the number') }).describe('API: an error (4xx). Page: the last click adds no row.'),
    z.object({ is: z.literal('listed'), text: textSchema }).describe('After the last step the list (page, or a GET api step) contains this text'),
    z.object({ is: z.literal('notListed'), text: textSchema }).describe('After the last step the list (page, or a GET api step) does not contain this text'),
    z.object({ is: z.literal('message'), text: z.string().min(1).max(200) }).describe('The page shows this message, word for word from the ticket'),
    z.object({ is: z.literal('counter'), label: z.string().min(1), change: z.number().int() }).describe('The number after this label changes by exactly this much in the last step, for example -1; 0 means it stays the same'),
  ])
  .describe('What a CORRECT app does after the last step, according to the ticket. Never the wrong result you saw.');

export function recipeSchema(users) {
  return z.object({
    criterion: z.number().int().min(1).max(20).nullable().describe('Number of the acceptance criterion this is about, or null'),
    steps: stepsSchema(users).describe('All steps from a fresh page. The last step is the one that shows the bug. Create your own data; do not rely on earlier tests.'),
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
  if ((expected.is === 'message' || expected.is === 'counter') && onApi) return `"${expected.is}" can only be checked on the page, so the last step must be on the page.`;
  // Only wording from the ticket is a requirement. Anything else is a guess about the app's texts.
  if (expected.is === 'message' && !inTicket(env, expected.text)) return 'The ticket does not contain this message. Use "refused" to check that nothing was saved, or "counter" for a number.';
  if ((expected.is === 'accepted' || expected.is === 'refused') && !onApi && (last.do !== 'click' || last.promptText !== undefined || !steps.some((s) => s.do === 'fill'))) {
    return 'On the page, "accepted" and "refused" are for filling in a form and clicking the button that adds the item. For other actions use "listed", "notListed" or "counter".';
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

/** What the page shows, as short text with long runs counted by code. */
const describePage = async (page) => shorten(await page.locator('body').ariaSnapshot({ timeout: 2_000 })).slice(0, 2_500);

/**
 * Runs the steps in a fresh browser, or on `livePage` when given: that page stays open and keeps its state.
 * `beforeLast` and `finish` get the helpers to look at the page.
 */
async function runSteps(env, steps, launchBrowser, beforeLast, finish, livePage) {
  let browser;
  let page;
  let id;
  let last;
  const log = [];
  const rows = () => page.getByRole('listitem').count();
  const rowTexts = () => page.getByRole('listitem').allTextContents();
  // Playwright's 'networkidle' only covers the first page load, so count the page's own requests instead.
  const open = new Set();
  const settle = async () => {
    const until = Date.now() + UI_TIMEOUT;
    for (let quiet = 0; quiet < 4; quiet = open.size ? 0 : quiet + 1) {
      if (Date.now() > until) throw new Error('the page never stopped loading');
      await page.waitForTimeout(50);
    }
  };
  const onRequest = (q) => open.add(q);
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
    const context = await browser.newContext();
    const origin = new URL(env.appUrl).origin;
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
    page = await context.newPage();
    page.setDefaultTimeout(UI_TIMEOUT);
    watch();
    await page.goto(env.appUrl, { waitUntil: 'networkidle', timeout: 15_000 });
  };
  try {
    if (!steps.length) await openPage();
    for (const [i, step] of steps.entries()) {
      if (step.do === 'api') {
        if (step.path.includes('{id}') && id === undefined) throw new Error('{id} was used before an api step returned an id');
        const path = step.path.replaceAll('{id}', encodeURIComponent(String(id)));
        last = await callApi(env, { ...step, path });
        log.push(`${step.method} ${path} as ${step.asUser} -> HTTP ${last.status}${last.measured.length ? ` (${last.measured.join('; ')})` : ''}`);
        // A failed preparation step means the last step tests nothing.
        if (i < steps.length - 1 && last.status >= 400) throw new Error(`preparation step ${i + 1} failed with HTTP ${last.status}`);
        try {
          id = JSON.parse(last.text)?.id ?? id;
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
      const scope = step.inRow ? page.getByRole('listitem').filter({ hasText: step.inRow }) : page;
      if (step.inRow) {
        await scope.first().waitFor({ timeout: UI_TIMEOUT });
        const found = await scope.count();
        if (found > 1) throw new Error(`${found} rows contain ${quote(step.inRow)}. Use text that only one row has`);
      }
      if (step.do === 'select') {
        await page.getByLabel(step.label, { exact: true }).selectOption({ label: step.option }, { timeout: UI_TIMEOUT });
        log.push(`select "${step.option}" in "${step.label}"`);
      } else if (step.do === 'fill') {
        const text = makeText(step.text);
        await page.getByLabel(step.label, { exact: true }).fill(text, { timeout: UI_TIMEOUT });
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
          await scope.getByRole('button', { name: step.button, exact: true }).click({ timeout: UI_TIMEOUT });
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
    return { ...(await finish({ page: steps.at(-1)?.do === 'api' ? undefined : page, last, rows, rowTexts })), log };
  } catch (error) {
    const shows = page ? await describePage(page).catch(() => undefined) : undefined;
    return { error: String(error?.message ?? error).split('\n')[0].slice(0, 200), log, shows };
  } finally {
    if (livePage && page) {
      page.off('request', onRequest);
      for (const done of ['requestfinished', 'requestfailed']) page.off(done, onDone);
    }
    await browser?.close();
  }
}

const quote = (text) => `"${shorten(text).slice(0, 100)}"`;

/** Runs the steps once. Returns { met, saw } or { error } when the run proves nothing. */
async function replayOnce(env, recipe, launchBrowser) {
  const { steps, expected } = recipe;
  const sent = recipeInputs({ steps }).map((i) => i.text.trim());
  const wanted = expected.text === undefined ? undefined : makeText(expected.text).trim();
  const before = {};
  const readCounter = async (page) => {
    const text = await page.locator('body').innerText();
    const at = text.indexOf(expected.label);
    const number = at === -1 ? null : text.slice(at + expected.label.length).match(/^\D{0,5}(\d+)/);
    return number ? Number(number[1]) : undefined;
  };
  const beforeLast = async ({ page, rows, rowTexts }) => {
    before.rows = await rows();
    before.listed = wanted !== undefined && (await rowTexts()).some((t) => t.includes(wanted));
    if (expected.is === 'counter') {
      before.counter = await readCounter(page);
      if (before.counter === undefined) throw new Error(`no number after ${quote(expected.label)} on the page before the last step`);
    }
  };

  const judge = async ({ page, last, rows, rowTexts }) => {
    if (last && !page) {
      const ok = last.status >= 200 && last.status < 300;
      const saw = `HTTP ${last.status}`;
      // A missing item says nothing about the rule being tested.
      if (last.status === 404 && expected.status !== 404) return { problem: 'the API answered 404: the item may not exist any more. Create it in an earlier api step and use {id}' };
      // An API that answers 200 but drops a value neither accepted nor refused it.
      const dropped = ok && droppedField(steps.at(-1).body, last.text);
      if (dropped) return { problem: `the API answered ${saw} but ignored "${dropped}": its answer shows another value. Test an action that really uses this value` };
      if (expected.is === 'accepted') return { met: ok, saw };
      if (expected.is === 'refused') {
        const exact = expected.status !== undefined && inTicket(env, expected.status);
        return { met: exact ? last.status === expected.status : last.status >= 400 && last.status < 500, saw };
      }
      if (!ok) return { problem: `the list request answered ${saw}` };
      const has = last.text.includes(JSON.stringify(wanted).slice(1, -1));
      return { met: has === (expected.is === 'listed'), saw: `the list ${has ? 'contains' : 'does not contain'} ${quote(wanted)}` };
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
    if (expected.is === 'listed' || expected.is === 'notListed') {
      const has = (await rowTexts()).some((t) => t.includes(wanted));
      return { met: has === (expected.is === 'listed'), saw: `the list ${has ? 'contains' : 'does not contain'} ${quote(wanted)}` };
    }
    const added = (await rows()) - before.rows;
    const alerts = (await page.getByRole('alert').allInnerTexts()).filter((t) => t.trim());
    return { met: expected.is === 'accepted' ? added > 0 : added <= 0, saw: `${added > 0 ? 'a row was added' : 'no row was added'}${alerts.length ? `, and the page shows ${alerts.map(quote).join(', ')}` : ''}` };
  };

  return runSteps(env, steps, launchBrowser, beforeLast, async (look) => {
    const { page } = look;
    let result = await judge(look);
    if (page) {
      // The page may still be drawing: give the correct result 2 seconds to appear, then look once more.
      const until = Date.now() + 2_000;
      while (Date.now() < until && !result.met) {
        await page.waitForTimeout(100);
        result = await judge(look);
      }
      await page.waitForTimeout(200);
      result = await judge(look);
    }
    if (result.problem) throw new Error(result.problem);
    // "It is not listed" is only a bug when we know the item exists.
    if (!result.met && expected.is === 'listed' && !before.listed && !sent.includes(wanted) && !(await existsInApi(env, steps.at(-1), wanted))) {
      throw new Error(`${quote(wanted)} was never seen in the list, so its absence proves nothing. Create it in an earlier step`);
    }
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
  return Object.keys(body).find((key) => key in answer && typeof (answer[key] ?? '') !== 'object' && plain(answer[key]) !== plain(body[key]));
}

/** For GET steps with a filter: is the item in the unfiltered list? */
async function existsInApi(env, last, wanted) {
  if (last.do !== 'api' || !last.path.includes('?')) return false;
  const all = await callApi(env, { ...last, path: last.path.split('?')[0] });
  return all.status < 300 && all.text.includes(JSON.stringify(wanted).slice(1, -1));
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
async function compareWithOld(env, recipe, launchBrowser) {
  const replay = await replayFresh(env, env.openOldApp, recipe, launchBrowser);
  if (replay.error) return { is: 'notPossible', reason: replay.error };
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
    const old = env.openOldApp ? await compareWithOld(env, recipe, launchBrowser) : undefined;
    return { verdict: 'confirmed', reason: `seen in ${REPLAYS} of ${REPLAYS} replays`, replays, ...(old ? { old } : {}) };
  }
  if (failed === 0) return { verdict: 'asExpected', reason: 'the app did what the recipe calls correct, in every replay', replays };
  return { verdict: 'unstable', reason: 'the problem appeared in only some replays', replays };
}
