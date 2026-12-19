#!/usr/bin/env node
// Prints cost and findings for one or more e2e explore reports:
//   node ticketcheck/model-cost.mjs results/*/report.json
// Cost is calculated from the token counts in the report and the list prices below (2026-12),
// so it is an estimate; the Anthropic Console has the billed amount.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// US dollars per million tokens. Cache writes are 1.25x input (5-minute cache).
const PRICES = {
  'claude-sonnet-5-5': () => ({ input: 2, output: 10, read: 0.1 }),
  // Haiku 5.5 costs 5x more for prompts above 100K tokens. The report only has the largest call per
  // step, so a step with any call above 100K is priced fully at the higher rate (never too low).
  'claude-haiku-5-5': (peak) =>
    peak > 100_000 ? { input: 0.5, output: 2.5, read: 0.05 } : { input: 0.1, output: 0.5, read: 0.01 },
};

const cell = (s) => String(s).replace(/[|\r\n]+/g, ' ').replace(/[<>`@]/g, '').slice(0, 160);

function summarize(report, proofUsage) {
  const run = report.run;
  let cost = 0;
  let tokens = 0;
  const models = new Set();
  const usages = run.results.flatMap((r) => r.attempts.flatMap((a) => a.steps.map((step) => step.model))).filter(Boolean);
  // The proof step (prove-findings.mjs) is a separate AI call with its own count.
  if (proofUsage?.inputTokens) usages.push({ ...proofUsage, proof: true });
  let proofTokens = 0;
  for (const m of usages) {
    const price = PRICES[m.model]?.(m.peakTokensPerCall ?? 0);
    if (!price) throw new Error(`No price for model ${m.model}`);
    const read = m.cacheReadTokens ?? 0;
    const write = m.cacheWriteTokens ?? 0;
    // inputTokens includes cached tokens.
    const fresh = Math.max(0, m.inputTokens - read - write);
    cost += (fresh * price.input + write * price.input * 1.25 + read * price.read + m.outputTokens * price.output) / 1e6;
    tokens += m.inputTokens + m.outputTokens;
    models.add(m.model);
    if (m.proof) proofTokens = m.inputTokens + m.outputTokens;
  }
  return {
    models: [...models].join(', ') || 'none',
    cost,
    tokens,
    reportedTokens: run.usage.modelTokens + proofTokens,
    minutes: run.durationMs / 60_000,
    ended: run.explore?.ended ?? 'no exploration',
    findings: run.explore?.findings ?? [],
  };
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Usage: node model-cost.mjs <report.json> ...');
  process.exit(2);
}
console.log('| Run | Model | Cost (estimate) | Tokens | Minutes | Ended | Issues | Warnings |\n|---|---|---|---|---|---|---|---|');
const details = [];
for (const file of files) {
  try {
    const proofFile = join(dirname(file), 'proofs.json');
    const s = summarize(JSON.parse(readFileSync(file, 'utf8')), existsSync(proofFile) ? JSON.parse(readFileSync(proofFile, 'utf8')).usage : undefined);
    if (s.tokens !== s.reportedTokens) {
      details.push(`\nWARNING ${cell(file)}: priced ${s.tokens} of ${s.reportedTokens} reported tokens, so the cost is incomplete.`);
    }
    const issues = s.findings.filter((f) => f.kind === 'issue').length;
    console.log(`| ${cell(file)} | ${cell(s.models)} | $${s.cost.toFixed(3)} | ${s.tokens} | ${s.minutes.toFixed(1)} | ${cell(s.ended)} | ${issues} | ${s.findings.length - issues} |`);
    details.push(`\n**${cell(file)}**\n`);
    details.push(...(s.findings.length ? s.findings.map((f) => `- ${cell(f.kind)}: ${cell(f.title)}`) : ['- no findings']));
  } catch (err) {
    process.exitCode = 1;
    console.log(`| ${cell(file)} | unreadable: ${cell(err.message)} | | | | | | |`);
  }
}
console.log(details.join('\n'));
