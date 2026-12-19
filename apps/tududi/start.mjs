// Starts one built copy of tududi on 127.0.0.1 with its own new SQLite database and two test users.
//   node start.mjs <built tududi folder> <port>
// The first start of a version prepares an empty database (about 8 seconds); later starts copy it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [folder, port] = process.argv.slice(2);
const root = resolve(folder);
const backend = join(root, 'backend');
const base = join(tmpdir(), 'ticketcheck-tududi');
const own = join(base, `run-${process.pid}`);
mkdirSync(base, { recursive: true });
rmSync(own, { recursive: true, force: true });
mkdirSync(join(own, 'uploads'), { recursive: true });

// Remove what stopped copies left behind.
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
for (const name of readdirSync(base)) {
  const pid = Number(/^run-(\d+)$/.exec(name)?.[1]);
  if (!pid || alive(pid)) continue;
  try {
    rmSync(join(base, name), { recursive: true, force: true });
  } catch {
    // Still being closed; the next start removes it.
  }
}

// Only the variables the app needs; nothing from this computer's own keys or tokens.
const url = `http://127.0.0.1:${port}`;
const keep = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME'].filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
const envFor = (db) => ({
  ...keep,
  NODE_ENV: 'development', HOST: '127.0.0.1', PORT: port, DB_FILE: db, TUDUDI_UPLOAD_PATH: join(own, 'uploads'),
  FRONTEND_URL: url, BACKEND_URL: url, BASE_URL: url, TUDUDI_ALLOWED_ORIGINS: url,
  TUDUDI_SESSION_SECRET: 'local-test-only-'.repeat(4), DISABLE_SCHEDULER: 'true', DISABLE_TELEGRAM: 'true', SEQUELIZE_LOGGING: 'false', RATE_LIMITING_ENABLED: 'false', SWAGGER_ENABLED: 'false',
});
const password = process.env.TUDUDI_TEST_LOGIN ?? 'test-password-1';

/** Moves something prepared into place; another copy may have done it first. */
const place = (from, to) => {
  try {
    renameSync(from, to);
  } catch (error) {
    if (!existsSync(to)) throw error;
  }
};

const newest = readdirSync(join(backend, 'migrations')).sort().at(-1);
const version = createHash('sha256').update(`${root}|${newest}|${statSync(import.meta.filename).mtimeMs}`).digest('hex').slice(0, 16);
const template = join(base, `empty-${version}.sqlite3`);
if (!existsSync(template)) {
  const db = join(own, 'template.sqlite3');
  const run = (...args) => {
    const r = spawnSync(process.execPath, args, { cwd: backend, env: envFor(db), encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) {
      console.error(args.join(' '), '\n', (r.stdout + r.stderr).slice(-2500));
      process.exit(1);
    }
  };
  run('scripts/db-prepare.js');
  run(join(root, 'node_modules', 'sequelize-cli', 'lib', 'sequelize'), 'db:migrate', '--config', 'config/database.js');
  run('scripts/user-create.js', 'ana@example.com', password, 'true');
  run('scripts/user-create.js', 'ben@example.com', password, 'false');
  const { DatabaseSync } = await import('node:sqlite');
  const data = new DatabaseSync(db);
  const columns = data.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  // Test users have already closed the first-time welcome screen.
  if (columns.includes('onboarded_at')) data.exec("UPDATE users SET onboarded_at = '2026-01-01 00:00:00.000 +00:00'");
  if (columns.includes('onboarding_starter')) data.exec("UPDATE users SET onboarding_starter = 'empty'");
  data.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  data.exec('PRAGMA journal_mode=DELETE');
  data.close();
  place(db, template);
}
if (!existsSync(join(backend, 'dist', 'index.html'))) {
  const pages = join(backend, `.dist-${process.pid}`);
  cpSync(join(root, 'dist'), pages, { recursive: true });
  cpSync(join(root, 'public', 'locales'), join(pages, 'locales'), { recursive: true });
  place(pages, join(backend, 'dist'));
  rmSync(pages, { recursive: true, force: true });
}

// The app runs inside this process, so stopping this process stops the app.
const db = join(own, 'app.sqlite3');
copyFileSync(template, db);
for (const name of Object.keys(process.env)) delete process.env[name];
Object.assign(process.env, envFor(db));
process.chdir(backend);
process.argv = [process.execPath, createRequire(join(backend, 'package.json')).resolve('./app.js')];
Module.runMain();
