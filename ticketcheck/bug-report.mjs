#!/usr/bin/env node
// Turns an e2e explore report plus the proof log into one short report:
//   node ticketcheck/bug-report.mjs <report.json> [proofs.jsonl]
// Only bugs our own code repeated are called confirmed. Everything else stays visible, merged, below.
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { recipeTexts } from './proof.mjs';

const clean = (s, max = 160) => String(s).replace(/[\r\n|]+/g, ' ').replace(/[<>`]/g, '').replace(/@/g, '(at)').trim().slice(0, max);

const EMPTY = /^\W*(placeholder|none|n\/?a|todo|tbd|-)?\W*$/i;
const NOISE = /\bno defect\b|\bfinding to be removed\b|\bplaceholder\W+ignore\b|^\W*placeholder\W*$/i;

/** A finding with no content, or one the AI itself took back. */
export function isNoise(f) {
  return NOISE.test(f.title) || /\bfinding is retracted\b/i.test(f.actual ?? '') || (EMPTY.test(f.expected ?? '') && EMPTY.test(f.actual ?? ''));
}

const STOP = new Set('a an the is are as of to in on by for with and or but not it its at be than instead title task tasks form add app exactly characters character char chars saved via'.split(' '));
const words = (s) => new Set(s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w && !STOP.has(w)).map((w) => w.replace(/(ed|es|s|ing)$/, '')));
const numbers = (s) => [...new Set(s.match(/\d+/g) ?? [])].sort().join(',');

/** Same claim in other words. Numbers must match: 119 and 120 characters are different claims. */
export function similar(a, b) {
  // "criterion 3" and the quoted error message are not part of the claim.
  const strip = (s) => s.replace(/\(?criteri(on|a)[^)]*\)?/gi, ' ').replace(/"[^"]*"/g, ' ');
  const [x, y] = [strip(a), strip(b)];
  if (numbers(x) !== numbers(y)) return false;
  const [p, q] = [words(x), words(y)];
  if (!p.size || !q.size) return a === b;
  const shared = [...p].filter((w) => q.has(w)).length;
  return shared / Math.min(p.size, q.size) >= 0.6 && shared >= Math.min(2, p.size, q.size);
}

export function mergeFindings(findings) {
  const groups = [];
  for (const f of findings) {
    const group = groups.find((g) => similar(g.title, f.title));
    if (group) group.count++;
    else groups.push({ title: f.title, kind: f.kind, count: 1 });
  }
  return groups;
}

const textKind = (value) => {
  if (value.trim() === '') return value === '' ? 'empty' : 'only spaces';
  if (value.length < 60) return value === value.trim() ? 'short' : 'short padded';
  return value === value.trim() ? `${value.length}` : `${value.trim().length} padded`;
};

/** Proofs of the same rule broken by the same kind of input are one bug, seen in several places. */
function bugKey({ recipe }) {
  const last = recipe.steps.at(-1);
  const unusual = recipeTexts(recipe).map(textKind).filter((k) => k !== 'short');
  if (recipe.criterion && unusual.length) return `${recipe.criterion}|${unusual.at(-1)}`;
  return JSON.stringify([recipe.criterion, last.do, last.method, last.path, last.button, last.label, recipe.correct]);
}

const place = ({ steps }) => {
  const last = steps.at(-1);
  if (last.do === 'api') return `API ${last.method} ${last.path.replace(/\/\d+/g, '/{id}')} as ${last.asUser}`;
  return `page: ${last.button ?? last.label ?? 'checkbox'}`;
};

const say = (check) => {
  if ('status' in check) return `HTTP ${check.status}`;
  if ('textChanges' in check) return `"${clean(check.textChanges, 80)}" changes`;
  if ('textSame' in check) return `"${clean(check.textSame, 80)}" stays the same`;
  if ('rowGone' in check) return `the row "${clean(check.rowGone, 80)}" disappears`;
  if ('newRow' in check) return check.newRow ? 'a new row is added' : 'no row is added';
  return 'visibleText' in check ? `"${clean(check.visibleText, 80)}" is shown` : `"${clean(check.hiddenText, 80)}" is not shown`;
};

export function buildReport(report, proofs = []) {
  const run = report.run;
  // A proof log left over from another run must not count.
  const during = proofs.filter((p) => p.at >= run.startedAt && p.at <= run.finishedAt);
  const all = run.explore?.findings ?? [];
  const real = all.filter((f) => !isNoise(f));

  const bugs = new Map();
  for (const p of during.filter((x) => x.verdict === 'confirmed')) {
    const key = bugKey(p);
    const bug = bugs.get(key) ?? { proof: p, titles: [], places: new Set() };
    bug.titles.push(p.recipe.title);
    bug.places.add(place(p.recipe));
    bugs.set(key, bug);
  }
  const confirmed = [...bugs.values()];
  const confirmedTitles = confirmed.flatMap((b) => b.titles);
  const disproved = during.filter((p) => p.verdict === 'disproved').map((p) => p.recipe.title);
  // The exact title wins over similarity, so a disproved claim is not hidden behind a similar confirmed one.
  const linked = (f, titles) => titles.includes(f.title) || titles.some((t) => similar(t, f.title));
  const rest = real.filter((f) => disproved.includes(f.title) || !linked(f, confirmedTitles));
  const rejected = rest.filter((f) => linked(f, disproved));
  const unproven = mergeFindings(rest.filter((f) => !rejected.includes(f)));
  return { confirmed, unproven, disproved: mergeFindings([...new Set(disproved)].map((title) => ({ title }))), noise: all.length - real.length, total: all.length, ended: run.explore?.ended };
}

export function toMarkdown(r) {
  const lines = [`**${r.confirmed.length} confirmed ${r.confirmed.length === 1 ? 'bug' : 'bugs'}** (repeated by code, not only claimed by AI)`, ''];
  if (r.ended !== 'finished') lines.push(`The exploration did not finish normally (${clean(r.ended ?? 'no exploration')}), so coverage is incomplete.`, '');
  for (const [i, b] of r.confirmed.entries()) {
    const { recipe, replays } = b.proof;
    lines.push(`${i + 1}. **${clean(recipe.title)}**${recipe.criterion ? ` (criterion ${recipe.criterion})` : ''}`);
    lines.push(`   - Expected: ${say(recipe.correct)}. Got: ${say(recipe.observed)}.`);
    lines.push(`   - Steps: ${replays[0].log.map((l) => clean(l)).join(' → ')}`);
    if (b.places.size > 1) lines.push(`   - Confirmed in: ${[...b.places].map((p) => clean(p)).join('; ')}`);
  }
  if (r.unproven.length) {
    lines.push('', `**Not proven (${r.unproven.length})**: claimed by the AI but not repeated by code. Check by hand.`);
    for (const g of r.unproven) lines.push(`- ${clean(g.title)}${g.count > 1 ? ` (reported ${g.count} times)` : ''}`);
  }
  if (r.disproved.length) {
    lines.push('', `**Rejected by the re-check (${r.disproved.length})**: the app behaved correctly.`);
    for (const g of r.disproved) lines.push(`- ${clean(g.title)}`);
  }
  if (r.noise) lines.push('', `${r.noise} empty or withdrawn ${r.noise === 1 ? 'finding was' : 'findings were'} removed.`);
  lines.push('', 'This is a first pass and does not replace your testing.');
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, log] = process.argv.slice(2);
  if (!file) {
    console.error('Usage: node bug-report.mjs <report.json> [proofs.jsonl]');
    process.exit(2);
  }
  const proofs = log && existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  console.log(toMarkdown(buildReport(JSON.parse(readFileSync(file, 'utf8')), proofs)));
}
