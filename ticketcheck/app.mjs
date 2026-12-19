// Reads the settings of the app under test: ticketcheck/app.json, or the file in TICKETCHECK_APP.
// With ticketcheck/context.md that is everything the tool needs to know about an app:
//   appUrl      where the app runs while the AI explores it
//   users       test users; their fields (email, password...) are only used by code, never shown to the AI
//   usersHelp   one sentence for the AI about who they are
//   signIn      { "cookie": "user={name}" }, or { "path", "body", "token" } for a sign-in request:
//               {field} is filled from the user, "$NAME" comes from an environment variable,
//               token = { "path", "field", "header" } for apps that want a token with every change
//   start       arguments for node that start a built copy: {dir}, {port}, {module:name} (found from dir)
//   rows        CSS selector of a list row, when the app does not use normal list items
//   ignoreInRows  parts of a row that say nothing about the item (default: buttons and menus)
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const fillIn = (text, values) => text.replace(/\{([\w:/.@-]+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole));
const secret = (value) => {
  if (typeof value !== 'string' || !/^\$[A-Z_0-9]+$/.test(value)) return value;
  const found = process.env[value.slice(1)];
  if (!found) throw new Error(`The environment variable ${value.slice(1)} is not set`);
  return found;
};

/** Signs in with a request and returns the cookies, plus the token header if the app wants one. */
async function signInByRequest({ path, body, token }, appUrl, values) {
  const cookies = new Map();
  const send = async (url, init = {}) => {
    const res = await fetch(new URL(url, appUrl), {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: { ...init.headers, ...(cookies.size ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) },
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      cookies.set(pair.slice(0, pair.indexOf('=')).trim(), pair.slice(pair.indexOf('=') + 1).trim());
    }
    return res;
  };
  const filled = Object.fromEntries(Object.entries(body).map(([key, text]) => [key, fillIn(text, values)]));
  const res = await send(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(filled) });
  if (res.status >= 400 || !cookies.size) throw new Error(`the test user could not sign in (HTTP ${res.status})`);
  const headers = {};
  if (token) {
    const answer = await (await send(token.path)).json();
    if (!answer[token.field]) throw new Error('the app gave no token after signing in');
    headers[token.header] = answer[token.field];
  }
  return { cookies, headers };
}

export function loadApp(file) {
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const valuesOf = (user) => ({ name: user, ...Object.fromEntries(Object.entries(settings.users[user]).map(([k, v]) => [k, secret(v)])) });
  const byRequest = !!settings.signIn.path;
  const newSession = async (appUrl, user) => {
    if (byRequest) return signInByRequest(settings.signIn, appUrl, valuesOf(user));
    const cookie = fillIn(settings.signIn.cookie, valuesOf(user));
    return { cookies: new Map([[cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)]]), headers: {} };
  };
  // API calls of one user share a session; every copy of the app has its own address, so its own sessions.
  const sessions = new Map();
  const contextFile = join(dirname(resolve(file)), settings.context ?? 'context.md');
  return {
    appUrl: process.env.APP_URL ?? settings.appUrl,
    users: Object.keys(settings.users),
    usersHelp: settings.usersHelp,
    rows: settings.rows,
    ignoreInRows: settings.ignoreInRows,
    context: existsSync(contextFile) ? readFileSync(contextFile, 'utf8') : '',
    /** Headers that make an API call come from this user. */
    async headersFor(appUrl, user) {
      const key = `${appUrl} ${user}`;
      if (!sessions.has(key)) sessions.set(key, newSession(appUrl, user));
      const { cookies, headers } = await sessions.get(key).catch((error) => {
        sessions.delete(key);
        throw error;
      });
      return { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    },
    /** Cookies of a new session for a browser page. Only for apps with a sign-in request; other apps sign in on the page. */
    ...(byRequest
      ? {
          async pageCookies(appUrl, user) {
            const { cookies } = await newSession(appUrl, user);
            return [...cookies].map(([name, value]) => ({ name, value, url: new URL(appUrl).origin }));
          },
        }
      : {}),
    /** Arguments for node that start a built copy of the app in `dir`. */
    startArgs(dir, port) {
      const root = resolve(dir);
      return settings.start.map((arg) => {
        const module = arg.match(/^\{module:(.+)\}$/);
        if (module) return createRequire(join(root, 'package.json')).resolve(module[1]);
        return fillIn(arg, { dir: root, port, settings: dirname(resolve(file)) });
      });
    },
  };
}

export const APP = loadApp(process.env.TICKETCHECK_APP ?? join(import.meta.dirname, 'app.json'));
