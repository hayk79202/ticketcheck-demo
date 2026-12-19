// Exact-length text: the AI names a length, code does the counting. No dependencies, so the report
// step can run without installing anything.

/** Today plus or minus some days as YYYY-MM-DD (UTC, like the CI machine). */
export const dateText = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

export function makeText(spec) {
  if (typeof spec === 'string') return spec;
  if ('daysFromToday' in spec) return dateText(spec.daysFromToday);
  const { char = 'a', length, spacesBefore = 0, spacesAfter = 0 } = spec;
  return ' '.repeat(spacesBefore) + char.repeat(length) + ' '.repeat(spacesAfter);
}

export function describeText(value) {
  const trimmed = value.trim().length;
  if (value.length === 0) return 'empty';
  if (trimmed === 0) return `${value.length} characters, only spaces`;
  if (trimmed === value.length && value.length <= 60) return `"${value}"`;
  return trimmed === value.length ? `${value.length} characters` : `${value.length} characters, ${trimmed} after trimming`;
}

/** Every text the recipe sends to the app with the field it goes into, as really typed. */
export const recipeInputs = (recipe) =>
  recipe.steps
    .flatMap((s) => (s.do === 'api' ? Object.entries(s.body ?? {}) : [[s.label, s.text], [s.button, s.promptText]]))
    .filter(([, v]) => typeof v === 'string' || (v !== null && typeof v === 'object'))
    .map(([field, v]) => ({ field: String(field), text: makeText(v) }));

/** Long runs of one character become "a x120", so nobody has to count them. */
export const shorten = (s) => s.replace(/([^\s\-=_])\1{19,}/g, (run, c) => `[${c} x${run.length}]`);

const isEmpty = (v) => v === null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const withoutEmpty = (v) => {
  if (Array.isArray(v)) return v.map(withoutEmpty);
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => !isEmpty(x)).map(([k, x]) => [k, withoutEmpty(x)]));
};

/** An API answer for the AI to read: without empty fields, and cut at `max` characters. */
export function compactJson(text, max = 3_000) {
  let short = text;
  try {
    const answer = JSON.parse(text);
    short = JSON.stringify(withoutEmpty(answer));
    if (short.length < JSON.stringify(answer).length) short += '\n(fields that are null, "", [] or {} are left out)';
  } catch {
    // Not JSON.
  }
  return short.length > max ? `${short.slice(0, max)}\n(the answer is longer; ask for one item or use a filter)` : short;
}

/** A page text without the parts the AI just read: 6 or more lines in a row that `before` also had. */
export function newPart(before, now) {
  if (!before) return now;
  const [a, b] = [before.split('\n'), now.split('\n')];
  const out = [];
  for (let i = 0; i < b.length; ) {
    let run = 0;
    for (let k = 0; k < a.length; k++) {
      let n = 0;
      while (i + n < b.length && k + n < a.length && b[i + n] === a[k + n]) n++;
      run = Math.max(run, n);
    }
    if (run >= 6) out.push(`(${run} lines here are the same as in the last full page text above)`);
    else out.push(b[i]);
    i += run >= 6 ? run : 1;
  }
  return out.join('\n');
}

/** Where the ticket begins in the goal; everything before it is our own instructions. */
export const TICKET_START = '=== TICKET ===';
