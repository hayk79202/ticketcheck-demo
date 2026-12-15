#!/usr/bin/env node
// Posts or updates one PR comment per mode from the exploration summaries.
// Runs in a separate job that has NO AI key; the exploring job has no write access.
// Reads: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, RUN_URL; summaries in results/e2e-<mode>/summary.md
import { readFileSync, existsSync } from 'node:fs';

const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, PR_NUMBER: pr, RUN_URL: runUrl } = process.env;
const api = (path, init = {}) =>
  fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
  });

const titles = {
  plain: 'Arm A · plain e2e (diff + PR text)',
  ticket: 'Arm B · e2e + raw linked ticket',
  charter: 'Arm C · TicketCheck charter (ticket + QA heuristics + context + API checks)',
};

const existing = await (await api(`/issues/${pr}/comments?per_page=100`)).json();
for (const [mode, title] of Object.entries(titles)) {
  const file = `results/e2e-${mode}/summary.md`;
  const summary = existsSync(file)
    ? readFileSync(file, 'utf8')
    : '_No summary: the run did not finish, or no linked issue with acceptance criteria was found. See the run log._';
  // Neutralize @mentions and cap the size (GitHub's comment limit is 65,536 characters).
  const safe = summary.replace(/@(?=\w)/g, '@\u200b').slice(0, 60000);
  const marker = `<!-- ticketcheck:${mode} -->`;
  const text = `${marker}\n### ${title}\n\n${safe}\n\n<sub>[Run and evidence](${runUrl})</sub>`;
  const found = Array.isArray(existing) && existing.find((c) => c.body?.startsWith(marker));
  const res = found
    ? await api(`/issues/comments/${found.id}`, { method: 'PATCH', body: JSON.stringify({ body: text }) })
    : await api(`/issues/${pr}/comments`, { method: 'POST', body: JSON.stringify({ body: text }) });
  console.log(`${mode}: ${res.status}`);
}
