// Starts a new copy of the built app for every check, so no check sees data left by another one.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

const START_TIMEOUT = 40_000;

const freePort = () =>
  new Promise((ok, no) => {
    const probe = createServer().once('error', no);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => ok(port));
    });
  });

/** The app runs code from the pull request, so it never gets our keys. */
const appEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/KEY|TOKEN|SECRET|PASSWORD/i.test(name)));

const running = new Set();
process.on('exit', () => running.forEach((child) => child.kill()));

/** Returns a function that starts one copy: { appUrl, close }. */
export function freshApp(app, dir) {
  return async () => {
    const port = await freePort();
    const appUrl = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, app.startArgs(dir, port), { cwd: resolve(dir), env: appEnv(), stdio: 'ignore' });
    running.add(child);
    let ended = false;
    const exit = new Promise((done) => {
      for (const event of ['exit', 'error']) {
        child.once(event, () => {
          ended = true;
          running.delete(child);
          done();
        });
      }
    });
    const close = async () => {
      child.kill();
      await exit;
    };
    for (const until = Date.now() + START_TIMEOUT; Date.now() < until && !ended; ) {
      if (await fetch(appUrl, { signal: AbortSignal.timeout(5_000) }).then((r) => r.ok, () => false)) {
        if (ended) break;
        return { appUrl, close };
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    await close();
    throw new Error('a fresh copy of the app did not start');
  };
}
