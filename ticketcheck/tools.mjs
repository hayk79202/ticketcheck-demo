// Tools for QA_MODE=proof: the AI decides what to test; code builds exact texts and repeats every bug.
import { defineTool } from 'e2e/agent';
import { tool } from 'ai';
import { z } from 'zod';
import { callApi, logProof, methodSchema, pathSchema, prove, recipeSchema, stepsSchema, textSchema, tryOnPage } from './proof.mjs';

const NEXT = {
  confirmed: 'CONFIRMED. Report it once with report_finding, using the same title. Do not report it again.',
  disproved: 'NOT A BUG: the app behaved correctly. Do not report it.',
  unstable: 'UNSTABLE: it did not happen every time. Report it once as a warning, not an issue.',
  invalid: 'NOT PROVEN. Fix the recipe and try once more, or do not report it.',
};

export function proofTools({ appUrl, users, usersHelp, cookieFor, logFile }) {
  const env = { appUrl, cookieFor };
  return {
    apiRequest: defineTool(
      tool({
        description:
          "Call this app's HTTP API directly as one of the test users, to check that the API enforces the same rules as the UI. Returns the status code, the exact length of each text sent, and the response body. For text over 60 characters use {char, length, spacesBefore, spacesAfter}: code builds and counts it.",
        inputSchema: z.object({
          method: methodSchema,
          path: pathSchema,
          asUser: z.enum(users).describe(usersHelp),
          body: z.record(z.string(), z.union([textSchema, z.number(), z.boolean(), z.null()])).optional(),
        }),
        execute: async (input) => {
          const res = await callApi(env, input);
          return `HTTP ${res.status}\n${res.measured.length ? `Sent: ${res.measured.join('; ')}\n` : ''}${res.text.slice(0, 4000)}`;
        },
      }),
      { mutates: true },
    ),
    tryOnPage: defineTool(
      tool({
        description:
          'Try something on the page and see the result: code does the steps in a fresh browser with exact text lengths, answers browser prompts (promptText), and returns what the page shows. Use it for every page check with long, padded or whitespace-only text, and for buttons that open a prompt. It judges nothing: compare the result with the ticket yourself. Sign in first with a select step.',
        inputSchema: z.object({ steps: stepsSchema(users) }),
        execute: async ({ steps }) => {
          const r = await tryOnPage(env, steps);
          return [
            r.error ? `A STEP FAILED (this is not a bug): ${r.error}` : `Done. List rows before the last step: ${r.rowsBefore}, after: ${r.rowsAfter}.`,
            ...r.log,
            ...(r.shows ? [`The page shows:\n${r.shows}`] : []),
          ].join('\n');
        },
      }),
      { mutates: true },
    ),
    proveBug: defineTool(
      tool({
        description:
          'Required before reporting any bug. Give the bug as a short recipe; code repeats it in a fresh browser or through the API, with exact text lengths, and tells you whether it is real.',
        inputSchema: recipeSchema(users),
        execute: async (recipe) => {
          const result = await prove(env, recipe);
          logProof(logFile, recipe, result);
          const replay = result.replays.at(-1);
          return [NEXT[result.verdict], `Reason: ${result.reason}`, ...(replay?.log ?? []), ...(replay?.shows ? [`The page shows:\n${replay.shows}`] : [])].join('\n');
        },
      }),
      { mutates: true },
    ),
  };
}
