#!/usr/bin/env node
// Turns an e2e explore report plus the results of prove-findings.mjs into one short report:
//   node ticketcheck/bug-report.mjs <report.json> <proofs.json>
// Only bugs our own code repeated are called confirmed. Everything else stays visible, merged, below.
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dateText, makeText, recipeInputs, shorten } from './text.mjs';

const clean = (s, max = 160) => String(s).replace(/[\r\n|]+/g, ' ').replace(/[<>`]/g, '').replace(/@/g, '(at)').trim().slice(0, max);

const EMPTY = /^\W*(placeholder|none|n\/?a|todo|tbd|-)?\W*$/i;
const NOISE = /\bno defect\b|\bfinding to be removed\b|\bplaceholder\W+ignore\b|^\W*placeholder\W*$/i;

/** A finding with no content, or one the AI itself took back. */
export function isNoise(f) {
  return NOISE.test(f.title) || /\bfinding is retracted\b|\bno defect found\b|\bentry should be discarded\b/i.test(f.actual ?? '') || (EMPTY.test(f.expected ?? '') && EMPTY.test(f.actual ?? ''));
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
    if (group) {
      group.count++;
      if (!group.titles.includes(f.title)) group.titles.push(f.title);
    } else groups.push({ title: f.title, titles: [f.title], kind: f.kind, count: 1, finding: f });
  }
  return groups;
}

/** What is special about a text, or null for ordinary short text. Lengths are left out on purpose. */
function oddity(text) {
  if (text === '') return 'empty';
  if (text.trim() === '') return 'only spaces';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    // 2027-02-30 looks like a date but does not exist: another mistake than a date that is too far away.
    const day = new Date(`${text}T00:00:00Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) return 'impossible date';
    return text > dateText() ? 'future date' : 'date today or earlier';
  }
  if (text !== text.trim()) return 'padded';
  return text.length > 60 ? 'long' : null;
}

/** Should the app have accepted the input? null when the recipe is not about that. */
function shouldAccept({ expected, steps }) {
  if (expected.is === 'accepted') return true;
  // A missing error message and the accepted input behind it are the same bug.
  if (expected.is === 'refused' || expected.is === 'message') return false;
  const sent = recipeInputs({ steps }).map((i) => i.text.trim()).filter(Boolean);
  const own = expected.text !== undefined && sent.includes(makeText(expected.text).trim());
  if (expected.is === 'notListed' && own) return false;
  return expected.is === 'listed' && steps.at(-1).do === 'click' && own ? true : null;
}

/**
 * Proofs with the same kind of odd input in the same field and the same mistake (wrongly accepted or
 * wrongly refused) are one bug, whatever criterion number or length the AI wrote down.
 */
function bugKey({ recipe, old }) {
  const before = old?.is === 'same';
  const last = recipe.steps.at(-1);
  const odd = recipeInputs(recipe)
    .map(({ field, text }) => ({ field: field.toLowerCase().split(' ')[0], kind: oddity(text) }))
    .filter((i) => i.kind);
  const accept = shouldAccept(recipe);
  if (odd.length && accept !== null) return JSON.stringify([odd.map((i) => `${i.field}: ${i.kind}`).sort(), accept, before]);
  return JSON.stringify([last.do, last.method, last.path?.replace(/\?.*$/, '').replace(/\/\d+/g, '/{id}'), last.button, last.label, ...(last.do === 'api' || !recipe.expected.text ? [] : [makeText(recipe.expected.text)]), recipe.expected.is, before]);
}

const place = ({ steps }) => {
  const last = steps.at(-1);
  if (last.do === 'api') return `API ${last.method} ${last.path.replace(/\/\d+/g, '/{id}')} as ${last.asUser}`;
  return `page: ${last.button ?? last.label ?? last.path ?? last.key ?? (last.do === 'signIn' ? 'first page' : 'checkbox')}`;
};

const whereIn = (inRow) => (inRow ? `a row with "${clean(inRow, 60)}"` : 'the list');

const say = ({ is, text, status, label, change, inRow }) =>
  ({
    accepted: () => 'it is accepted',
    refused: () => `it is refused${status ? ` (${status})` : ''}`,
    listed: () => `"${clean(shorten(makeText(text)), 80)}" is in ${whereIn(inRow)}`,
    notListed: () => `"${clean(shorten(makeText(text)), 80)}" is not in ${whereIn(inRow)}`,
    shown: () => `"${clean(shorten(makeText(text)), 80)}" is on the page`,
    notShown: () => `"${clean(shorten(makeText(text)), 80)}" is not on the page`,
    message: () => `the message "${clean(text, 80)}" is shown`,
    counter: () => `the number after "${clean(label, 60)}" changes by ${change}`,
  })[is]();

const stepsOf = (check) => check.replays[0].log.map((l) => clean(l)).join(' → ');

export function buildReport(report, proofs) {
  const explore = report.run.explore;
  const all = explore?.findings ?? [];
  const real = all.filter((f) => !isNoise(f));
  // Without proof results nothing is confirmed, but nothing disappears either.
  const results = proofs?.results ?? mergeFindings(real).map((g) => ({ ...g, verdict: 'unproven', reason: 'the check did not run' }));

  const bugs = new Map();
  for (const r of results.filter((x) => x.verdict === 'confirmed')) {
    const key = bugKey(r.proof);
    const bug = bugs.get(key) ?? { title: r.title, proof: r.proof, titles: new Set(), places: new Set() };
    r.titles.forEach((t) => bug.titles.add(t));
    bug.places.add(place(r.proof.recipe));
    bugs.set(key, bug);
  }
  return {
    confirmed: [...bugs.values()].filter((b) => b.proof.old?.is !== 'same'),
    alsoBefore: [...bugs.values()].filter((b) => b.proof.old?.is === 'same'),
    compared: proofs?.comparedWithOld === true,
    unproven: results.filter((r) => r.verdict === 'unproven'),
    outside: results.filter((r) => r.verdict === 'outside'),
    notSeen: results.filter((r) => r.verdict === 'notSeen'),
    noise: all.length - real.length,
    ended: explore?.ended,
    unfinished: (explore?.steps ?? []).filter((s) => s.status !== 'passed'),
  };
}

export function toMarkdown(r) {
  const total = r.confirmed.length + r.alsoBefore.length;
  const split = r.alsoBefore.length ? `: ${r.confirmed.length} new, ${r.alsoBefore.length} also in the old version` : '';
  const lines = [`**${total} ${total === 1 ? 'problem' : 'problems'} confirmed by code${split}**`, ''];
  if (r.ended !== 'finished') lines.push(r.ended === 'time' ? 'The time limit was reached, so parts of the ticket may not be tested.' : `The exploration did not finish normally (${clean(r.ended ?? 'no exploration')}), so coverage is incomplete.`, '');
  const list = (bugs) => {
    for (const [i, b] of bugs.entries()) {
      const { recipe, replays, old } = b.proof;
      lines.push(`${i + 1}. **${clean(b.title)}**${recipe.criterion ? ` (criterion ${recipe.criterion})` : ''}`);
      lines.push(`   - Expected: ${say(recipe.expected)}. Seen: ${clean(replays[0].saw)}.`);
      lines.push(`   - Steps: ${stepsOf(b.proof)}`);
      if (old?.is === 'different') lines.push('   - The old version does this correctly.');
      if (old?.is === 'notPossible') lines.push('   - These steps do not work on the old version, so it could not be compared.');
      const others = [...b.titles].filter((t) => t !== b.title);
      if (others.length) lines.push(`   - Same check for these reports (only the steps above were repeated): ${others.map((t) => clean(t)).join('; ')}`);
      if (b.places.size > 1) lines.push(`   - Confirmed in: ${[...b.places].map((p) => clean(p)).join('; ')}`);
    }
  };
  if (r.confirmed.length && r.alsoBefore.length) lines.push('**New in this change**', '');
  list(r.confirmed);
  if (r.alsoBefore.length) {
    // Not "ignore": a missing new rule also looks like this.
    lines.push('', `**Also in the old version (${r.alsoBefore.length})**: the app already did this before the change. If the ticket asks for a new rule here, the work is not finished. If not, this pull request did not cause it.`, '');
    list(r.alsoBefore);
  }
  if (r.confirmed.length && !r.compared) lines.push('', 'The old version was not available, so these may have existed before this change.');
  if (r.unproven.length) {
    lines.push('', `**Not proven (${r.unproven.length})**: the AI reported this, but code could not decide. Please check by hand.`);
    for (const g of r.unproven) lines.push(`- ${clean(g.title)} (${clean(g.reason)})`);
  }
  if (r.outside.length) {
    lines.push('', `**Not covered by the ticket (${r.outside.length})**: remarks from the AI, not tested by code.`);
    for (const g of r.outside) lines.push(`- ${clean(g.title)} (${clean(g.reason)})`);
  }
  if (r.notSeen.length) {
    // Never "the app is fine": we only know what this one check did.
    lines.push('', `**Not seen again (${r.notSeen.length})**: one check did not show the problem. Look at what was checked before you ignore it.`);
    for (const g of r.notSeen) lines.push(`- ${clean(g.title)}`, `   - Checked that ${say(g.proof.recipe.expected)}, and that is what happened: ${stepsOf(g.proof)}`);
  }
  if (r.unfinished.length) {
    lines.push('', `**Not fully tested (${r.unfinished.length})**: these parts stopped early, so problems there may be missing.`);
    for (const s of r.unfinished) lines.push(`- ${clean(s.title)} (${s.status === 'exhausted' ? 'too many actions' : clean(s.status)})`);
  }
  if (r.noise) lines.push('', `${r.noise} empty or withdrawn ${r.noise === 1 ? 'report was' : 'reports were'} removed.`);
  lines.push('', 'This is a first pass and does not replace your testing.');
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, proofFile] = process.argv.slice(2);
  if (!file) {
    console.error('Usage: node bug-report.mjs <report.json> <proofs.json>');
    process.exit(2);
  }
  const proofs = proofFile && existsSync(proofFile) ? JSON.parse(readFileSync(proofFile, 'utf8')) : undefined;
  console.log(toMarkdown(buildReport(JSON.parse(readFileSync(file, 'utf8')), proofs)));
}
