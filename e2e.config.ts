import type { E2EConfig } from 'e2e';
import { defineTool } from 'e2e/agent';
import { surfaceOf, web } from '@e2e-dev/web/engine';
import { anthropic } from '@ai-sdk/anthropic';
import { tool } from 'ai';
import { z } from 'zod';
import { existsSync, readFileSync } from 'node:fs';
import { APP } from './ticketcheck/app.mjs';
import { proofTools } from './ticketcheck/tools.mjs';

const APP_URL = APP.appUrl;
const MODE = process.env.QA_MODE ?? 'plain'; // plain | ticket | charter | proof

// Team context: product vocabulary and rules the agent should know.
// Only the charter and proof modes get it: plain mode is what a team gets by installing e2e on its own.
// GOAL_FILE: rules and ticket from build-charter.mjs. A goal on the command line may only have 2,000 characters.
const goalFile = process.env.GOAL_FILE;
if (goalFile && !existsSync(goalFile)) throw new Error(`GOAL_FILE ${goalFile} does not exist`);
const context = MODE === 'charter' || MODE === 'proof' ? [goalFile ? readFileSync(goalFile, 'utf8') : '', APP.context && `=== ABOUT THE APP ===\n${APP.context}`].filter(Boolean).join('\n\n') : '';

// TicketCheck layer: lets the agent probe the app's own API as a given test user,
// so it can catch rules the UI hides but the API doesn't enforce.
// Restricted to this app's /api/ paths (no other hosts) and to the demo's test users.
const apiRequest = defineTool(
  tool({
    description:
      "Call this app's HTTP API directly as one of the test users, to check that the API enforces the same rules as the UI. Returns the status code and the response body.",
    inputSchema: z.object({
      method: z.enum(['GET', 'POST', 'PATCH', 'DELETE']),
      path: z.string().regex(/^\/api\/[A-Za-z0-9/_?=&%.-]*$/, 'Must be an /api/ path of this app'),
      asUser: z.enum(['ana', 'ben', 'cara']).describe('ana is an admin; ben and cara are members'),
      body: z.record(z.string(), z.unknown()).optional(),
    }),
    execute: async ({ method, path, asUser, body }) => {
      const res = await fetch(new URL(path, APP_URL), {
        method,
        headers: { cookie: `user=${asUser}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      return `HTTP ${res.status}\n${text.slice(0, 4000)}`;
    },
  }),
  { mutates: true },
);

const engine = web();

export default {
  agents: {
    default: {
      // The key comes from ANTHROPIC_API_KEY (repository secret). E2E_MODEL lets you try a cheaper model.
      model: anthropic(process.env.E2E_MODEL ?? 'claude-sonnet-5-5'),
      ...(context ? { context } : {}),
      ...(MODE === 'charter' ? { tools: { apiRequest } } : {}),
      // Proof mode: exact-length texts and dates; prove-findings.mjs repeats every reported bug afterwards.
      ...(MODE === 'proof' ? { tools: proofTools(APP, () => surfaceOf(engine)!.page()) } : {}),
    },
  },
  targets: [
    {
      engine,
      app: {
        url: APP_URL,
        // Production build, not `npm run dev`: a dev server is still compiling when the agent
        // starts clicking, so the page looks dead to it. CI runs `npm run build` first.
        // APP_DIR: a built copy of the app somewhere else, started as ticketcheck/app.json says.
        command: {
          ...(process.env.APP_DIR
            ? { executable: process.execPath, args: APP.startArgs(process.env.APP_DIR, Number(new URL(APP_URL).port)) }
            : { executable: 'npm', args: ['run', process.env.CI ? 'start' : 'dev'] }),
          reuseExisting: true,
          log: '.e2e/logs/app.log',
        },
      },
    },
  ],
  // PR comments are posted by a separate job without the AI key (see .github/workflows/ticket-qa.yml).
} satisfies E2EConfig;
