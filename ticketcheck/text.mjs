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
