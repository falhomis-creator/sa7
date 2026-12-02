// T067 — Sets the admin password, from the server only (FR-010; data-model.md "admin_users").
//
//   cd C:\Sa7Portal\backend
//   node --env-file-if-exists=..\.env dist\admin\set-password.js fares
//
// Asks for the password twice without showing it (never as an argument: it would stay in the
// PowerShell history and the process list). Creates the account if it is not there; otherwise
// replaces the password, unlocks the account and signs it out everywhere. The backend may keep
// running. Exit code 0 = ok, 1 = failed.
//
// --stdin reads the two lines from a pipe instead of the keyboard (the tests use it).

import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolvePaths } from '../config.js';
import { openDatabase, type Db } from '../db/db.js';
import { publicPort } from '../nginx/values.js';
import { PASSWORD_MIN, setPassword, USERNAME } from './auth.js';

export interface Io {
  /** Asks without showing what is typed. */
  ask: (prompt: string) => Promise<string>;
  print: (line: string) => void;
}

const USAGE = 'usage: node --env-file-if-exists=..\\.env dist\\admin\\set-password.js <user name>';

export async function run(args: string[], io: Io, openDb: () => Db, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const name = args.find((a) => !a.startsWith('--'));
  const fail = (why: string) => {
    io.print(`RESULT set-password: FAILED - ${why}`);
    return 1;
  };
  if (!name || args.filter((a) => !a.startsWith('--')).length !== 1) return fail(USAGE);
  if (!USERNAME.test(name)) return fail('the user name must be 3-32 letters, digits, ".", "_" or "-"');

  let db: Db;
  try {
    db = openDb();
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'admin_users'").get()) return fail('the database has no admin tables yet: start the backend once');
    io.print(`Password for "${name}" (at least ${PASSWORD_MIN} characters; nothing shows while typing).`);
    const first = await io.ask('Password: ');
    const second = await io.ask('Again:    ');
    if (first !== second) return fail('the two passwords are not the same; nothing was changed');
    let r;
    try {
      r = setPassword(db, name, first);
    } catch (e) {
      return fail(`${e instanceof Error ? e.message : String(e)}; nothing was changed`);
    }
    const what = r.created ? 'account created' : `password changed, account unlocked, ${r.sessionsEnded} session(s) signed out`;
    let port = 8088;
    try {
      port = publicPort(env);
    } catch {
      // the address below is only a hint
    }
    io.print(`Sign in on the server at http://127.0.0.1${port === 80 ? '' : `:${port}`}/admin`);
    io.print(`RESULT set-password: OK - "${name}": ${what}`);
    return 0;
  } finally {
    db.close();
  }
}

/** Reads one line from the keyboard with nothing echoed. Ctrl+C cancels. */
function askHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  return new Promise((resolve, reject) => {
    let buf = '';
    const done = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        const c = ch.charCodeAt(0);
        if (c === 13 || c === 10) {
          done();
          resolve(buf);
          return;
        }
        if (c === 3) {
          done();
          reject(new Error('cancelled'));
          return;
        }
        if (c === 8 || c === 127) buf = [...buf].slice(0, -1).join('');
        else if (c >= 32) buf += ch;
      }
    };
    process.stdout.write(prompt);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

/** For --stdin: the lines of the whole input, one per question. */
async function pipedAnswers(): Promise<() => Promise<string>> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk as string;
  const lines = text.split(/\r?\n/);
  return async () => lines.shift() ?? '';
}

const isEntry = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  const args = process.argv.slice(2);
  const piped = args.includes('--stdin');
  const io: Io = { ask: askHidden, print: (l) => console.log(l) };
  const start = async () => {
    if (piped) {
      const next = await pipedAnswers();
      io.ask = () => next();
    } else if (!process.stdin.isTTY) {
      console.log('RESULT set-password: FAILED - run it in a PowerShell window: it asks for the password from the keyboard');
      return 1;
    }
    const file = resolvePaths().db;
    return run(args, io, () => {
      if (!existsSync(file)) throw new Error(`no database at ${file}: start the backend once`);
      return openDatabase(file);
    });
  };
  start().then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.log(`RESULT set-password: FAILED - ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    },
  );
}
