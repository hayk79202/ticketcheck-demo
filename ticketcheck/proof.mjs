// Bug proof: the AI describes a bug as a small recipe, and this code (no AI) repeats it.
// A bug is CONFIRMED only when, in every replay, the correct behaviour is absent AND the exact wrong
// behaviour the AI described is present. A broken recipe (missing button, wrong URL) is never a bug.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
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
        z.object({ do: z.literal('toggle'), inRow: z.string().min(1).describe('Text of the list row whose checkbox to click') }),
        z.object({
          do: z.literal('click'),
          button: z.string(),
          inRow: z.string().min(1).optional().describe('Text of the list row that holds the button'),
          promptText: textSchema.optional().describe('Answer for a browser prompt this click opens'),
        }),
      ]),
    )
    .min(1)
    .max(8);
}

export function recipeSchema(users) {
  return z.object({
    title: z.string().min(8).max(160).describe('What is wrong, in one line. Use the same title in report_finding.'),
    criterion: z.number().int().min(1).max(20).nullable().describe('Number of the acceptance criterion this breaks, or null'),
    steps: stepsSchema(users).describe('All steps from a fresh page. The last step is the one that shows the bug. Create your own data; do not rely on earlier tests.'),
    correct: z
      .union([
        z.object({ status: z.number().int() }).strict(),
        z.object({ visibleText: z.string().min(1) }).strict(),
        z.object({ hiddenText: z.string().min(1) }).strict(),
        z.object({ newRow: z.boolean() }).strict(),
        z.object({ textChanges: z.string().min(1) }).strict().describe('The text starting with this must change in the last step, for example a counter. Give the part before the number.'),
      ])
      .describe('What a correct app shows after the last step, taken from the ticket'),
    observed: z
      .union([
        z.object({ status: z.number().int() }).strict(),
        z.object({ visibleText: z.string().min(1) }).strict(),
        z.object({ newRow: z.boolean() }).strict(),
        z.object({ textSame: z.string().min(1) }).strict().describe('The text did not change in the last step. Use together with textChanges.'),
        z.object({ rowGone: z.string().min(1) }).strict().describe('A row with this text was listed before the last step and is missing after it'),
      ])
      .describe('The wrong result you saw instead. It must contradict `correct`.'),
  });
}

/** Text lengths the title talks about ("119-char title"). Quoted app messages are not claims. */
const claimedLengths = (title) =>
  [...title.replace(/"[^"]*"/g, ' ').matchAll(/(\d+)(?:\s+\w+)?[\s-]*(?:char|letter|space)/gi)].map((m) => Number(m[1]));

/** Problems that make a recipe unable to prove anything. Returns a message for the AI, or null. */
export function recipeProblem(recipe) {
  const { textChanges } = recipe.correct;
  if ((textChanges || recipe.observed.textSame) && textChanges !== recipe.observed.textSame) return 'Use textChanges in `correct` and textSame in `observed` together, with the same text.';
  const last = recipe.steps.at(-1);
  const kinds = [recipe.correct, recipe.observed];
  if (kinds.some((k) => 'status' in k) && last.do !== 'api') return 'A status can only be checked when the last step is an api step.';
  if (kinds.some((k) => !('status' in k)) && last.do === 'api') return 'When the last step is an api step, give a status in both `correct` and `observed`.';
  if (JSON.stringify(recipe.correct) === JSON.stringify(recipe.observed)) return '`correct` and `observed` are the same, so there is no bug to prove.';
  // A hand-typed long text has an unknown length, so it may never match and "prove" anything.
  if (kinds.some((k) => Object.values(k).some((v) => typeof v === 'string' && /(\S)\1{19,}/.test(v)))) {
    return 'Do not copy long text into `correct` or `observed`. To check that the text was saved, use {newRow: true}.';
  }
  // A right answer about a 121-character text must not "confirm" a claim about 120 characters.
  const claimed = claimedLengths(recipe.title);
  const sent = recipeInputs(recipe).flatMap(({ text: t }) => [t.length, t.trim().length, t.length - t.trim().length]);
  if (claimed.length && !claimed.some((n) => sent.includes(n))) {
    return `The title talks about ${claimed.join(' and ')} characters, but the texts sent have other lengths. Fix the title or the text.`;
  }
  if (recipe.observed.newRow === false) return '`observed` {newRow: false} also fits a broken recipe. Run the same steps with tryOnPage, then name the wrong text the page shows (visibleText).';
  if ([401, 404, 405].includes(recipe.observed.status) && ![401, 404, 405].includes(recipe.correct.status) && recipe.steps.length === 1 && last.path?.match(/\/\d+/)) {
    return 'The item may simply not exist any more. Create it in an earlier api step and use {id} in the path.';
  }
  return null;
}

// ---- Replay. ----

/** What the page shows, as short text with long runs counted by code. */
const describePage = async (page) => shorten(await page.locator('body').ariaSnapshot({ timeout: 2_000 })).slice(0, 2_500);

/** Runs the steps in a fresh browser. `beforeLast` and `finish` get the helpers to look at the page. */
async function runSteps(env, steps, launchBrowser, beforeLast, finish) {
  let browser;
  let page;
  let id;
  let last;
  const log = [];
  const rows = () => page.getByRole('listitem').count();
  const rowsWith = (text) => page.getByRole('listitem').filter({ hasText: text }).count();
  const textOf = (text) => page.getByText(text).first().textContent({ timeout: 1_000 });
  // Playwright's 'networkidle' only covers the first page load, so count the page's own requests instead.
  const open = new Set();
  const settle = async () => {
    const until = Date.now() + UI_TIMEOUT;
    for (let quiet = 0; quiet < 4; quiet = open.size ? 0 : quiet + 1) {
      if (Date.now() > until) throw new Error('the page never stopped loading');
      await page.waitForTimeout(50);
    }
  };
  try {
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
      if (!page) {
        browser = await launchBrowser();
        const context = await browser.newContext();
        const origin = new URL(env.appUrl).origin;
        await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
        page = await context.newPage();
        page.setDefaultTimeout(UI_TIMEOUT);
        page.on('request', (q) => open.add(q));
        for (const done of ['requestfinished', 'requestfailed']) page.on(done, (q) => open.delete(q));
        await page.goto(env.appUrl, { waitUntil: 'networkidle', timeout: 15_000 });
      }
      if (i === steps.length - 1) {
        await settle();
        await beforeLast({ rows, rowsWith, textOf });
      }
      const scope = step.inRow ? page.getByRole('listitem').filter({ hasText: step.inRow }).first() : page;
      if (step.do === 'select') {
        await page.getByLabel(step.label, { exact: true }).selectOption({ label: step.option });
        log.push(`select "${step.option}" in "${step.label}"`);
      } else if (step.do === 'fill') {
        const text = makeText(step.text);
        await page.getByLabel(step.label, { exact: true }).fill(text);
        log.push(`fill "${step.label}" with ${describeText(text)}`);
      } else if (step.do === 'toggle') {
        await scope.getByRole('checkbox').click();
        log.push(`toggle the checkbox of "${step.inRow.slice(0, 40)}"`);
      } else {
        const answer = step.promptText === undefined ? undefined : makeText(step.promptText);
        let prompted = false;
        const onDialog = (dialog) => {
          prompted = true;
          log.push(`the browser asked: "${dialog.message().slice(0, 100)}"`);
          return answer === undefined ? dialog.dismiss() : dialog.accept(answer);
        };
        page.once('dialog', onDialog);
        await scope.getByRole('button', { name: step.button, exact: true }).click();
        page.off('dialog', onDialog);
        if (answer !== undefined && !prompted) throw new Error(`"${step.button}" opened no prompt`);
        log.push(`click "${step.button}"${answer === undefined ? '' : ` and answer the prompt with ${describeText(answer)}`}`);
      }
      if (i < steps.length - 1) await settle();
    }
    if (page) await settle();
    return { ...(await finish({ page, last, rows, rowsWith, textOf })), log };
  } catch (error) {
    const shows = page ? await describePage(page).catch(() => undefined) : undefined;
    return { error: String(error?.message ?? error).split('\n')[0].slice(0, 200), log, shows };
  } finally {
    await browser?.close();
  }
}

function replayOnce(env, recipe, launchBrowser) {
  let rowsBefore = 0;
  let textBefore;
  const watched = recipe.correct.textChanges ?? recipe.observed.textSame;
  const beforeLast = async ({ rows, rowsWith, textOf }) => {
    rowsBefore = await rows();
    if (watched) textBefore = await textOf(watched);
    if ('rowGone' in recipe.observed && !(await rowsWith(recipe.observed.rowGone))) throw new Error(`no row with "${recipe.observed.rowGone}" before the last step`);
  };
  return runSteps(env, recipe.steps, launchBrowser, beforeLast, async ({ page, last, rows, rowsWith, textOf }) => {
    const holds = async (check) => {
      if ('status' in check) return last.status === check.status;
      if ('newRow' in check) return (await rows()) > rowsBefore === check.newRow;
      if ('textChanges' in check) return (await textOf(check.textChanges)) !== textBefore;
      if ('textSame' in check) return (await textOf(check.textSame)) === textBefore;
      if ('rowGone' in check) return (await rowsWith(check.rowGone)) === 0;
      const visible = await page.getByText(check.visibleText ?? check.hiddenText).filter({ visible: true }).count();
      return 'visibleText' in check ? visible > 0 : visible === 0;
    };
    if (page) {
      // The page may still be drawing: wait until the described wrong result appears, then look once more.
      const until = Date.now() + 2_000;
      while (Date.now() < until && !(await holds(recipe.observed))) await page.waitForTimeout(100);
      await page.waitForTimeout(200);
    }
    const result = { correct: await holds(recipe.correct), observed: await holds(recipe.observed) };
    // Neither or both: show the AI what the page really says, so it can fix the recipe.
    return page && result.correct === result.observed ? { ...result, shows: await describePage(page) } : result;
  });
}

/** Runs steps on the page once and says what happened. Looks only; judges nothing. */
export async function tryOnPage(env, steps, launchBrowser = defaultBrowser) {
  if (steps.at(-1).do === 'api') return { error: 'The last step must be on the page. For API calls use apiRequest.', log: [] };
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
  );
}

async function defaultBrowser() {
  const { chromium } = await import('playwright-core');
  return chromium.launch();
}

export async function prove(env, recipe, launchBrowser = defaultBrowser) {
  const problem = recipeProblem(recipe);
  if (problem) return { verdict: 'invalid', reason: problem, replays: [] };
  const replays = [];
  for (let i = 0; i < REPLAYS; i++) {
    const replay = await replayOnce(env, recipe, launchBrowser);
    replays.push(replay);
    if (replay.error) return { verdict: 'invalid', reason: replay.error, replays };
  }
  if (replays.every((r) => r.observed && !r.correct)) return { verdict: 'confirmed', reason: `seen in ${REPLAYS} of ${REPLAYS} replays`, replays };
  if (replays.every((r) => r.correct && !r.observed)) return { verdict: 'disproved', reason: 'the app behaved correctly in every replay', replays };
  if (replays.some((r) => r.observed && !r.correct)) return { verdict: 'unstable', reason: 'the bug appeared in only some replays', replays };
  return { verdict: 'invalid', reason: 'the app showed neither only the correct nor only the described wrong result', replays };
}

export function logProof(file, recipe, result) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), recipe, ...result })}\n`);
}
