// Tools for QA_MODE=proof: the AI decides what to test; code builds exact texts and dates.
// Reported bugs are repeated afterwards by prove-findings.mjs.
import { defineTool } from 'e2e/agent';
import { tool } from 'ai';
import { z } from 'zod';
import { compactJson, newPart } from './text.mjs';
import { bodySchema, callApi, methodSchema, pathSchema, stepsSchema, tryOnPage } from './proof.mjs';

/** `livePage` returns the page the AI is looking at, so the tool and the AI always see the same screen. */
export function proofTools(app, livePage) {
  const { users, usersHelp } = app;
  // The last page text sent in full. Every step of the exploration is a new conversation, and old messages can be
  // cut, so a later answer may only point to this text when the AI can still see it.
  let full;
  const canSee = (messages) => full && JSON.stringify(messages ?? []).includes(JSON.stringify(full).slice(1, -1));
  return {
    apiRequest: defineTool(
      tool({
        description:
          "Call this app's HTTP API directly as one of the test users, to check that the API enforces the same rules as the UI. Returns the status code, the exact length of each text sent, and the response body. For text over 60 characters use {char, length, spacesBefore, spacesAfter}: code builds and counts it. For dates use {daysFromToday}.",
        inputSchema: z.object({
          method: methodSchema,
          path: pathSchema,
          asUser: z.enum(users).describe(usersHelp),
          body: bodySchema.optional(),
        }),
        execute: async (input) => {
          const res = await callApi(app, input);
          return `HTTP ${res.status}\n${res.measured.length ? `Sent: ${res.measured.join('; ')}\n` : ''}${compactJson(res.text)}`;
        },
      }),
      { mutates: true },
    ),
    tryOnPage: defineTool(
      tool({
        description:
          'Do steps on the page you are looking at and see the result: code does them with exact text lengths, answers browser prompts (promptText), and returns what the page shows. The page stays as it is afterwards: you stay signed in, and filters and checkboxes keep their state, so do not repeat earlier steps. Use it for every page check with long, padded or whitespace-only text, and for buttons that open a prompt. ' +
          (app.pageCookies ? 'Sign in and change the user only with the step {do: "signIn", asUser}: there are no passwords for you. ' : '') +
          'It judges nothing: compare the result with the ticket yourself.',
        inputSchema: z.object({ steps: stepsSchema(users, { signIn: !!app.pageCookies }) }),
        execute: async ({ steps }, { messages } = {}) => {
          const r = await tryOnPage(app, steps, { livePage: livePage() });
          const shows = r.shows && (canSee(messages) ? newPart(full, r.shows) : r.shows);
          if (shows && shows === r.shows) full = shows;
          return [
            r.error ? `A STEP FAILED (this is not a bug): ${r.error}` : `Done. List rows before the last step: ${r.rowsBefore}, after: ${r.rowsAfter}.`,
            ...r.log,
            ...(shows ? [`The page shows:\n${shows}`] : []),
          ].join('\n');
        },
      }),
      { mutates: true },
    ),
  };
}
