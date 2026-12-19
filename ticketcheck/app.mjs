// What the tools need to know about the app under test. The only app-specific file besides context.md.
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

export const APP = {
  appUrl: process.env.APP_URL ?? 'http://127.0.0.1:3000',
  users: ['ana', 'ben', 'cara'],
  usersHelp: 'ana is an admin; ben and cara are members',
  cookieFor: (user) => `user=${user}`,
  /** How to start a built copy of the app in `dir` (arguments for node). */
  startArgs: (dir, port) => [createRequire(join(resolve(dir), 'package.json')).resolve('next/dist/bin/next'), 'start', '-p', String(port), '-H', '127.0.0.1'],
};
