// One of the processes of tests/integration/cards-race.test.ts: its own connection to the shared
// database file, and `count` draws by `count` different people, started at the same wall-clock
// moment as the other processes. Prints one JSON line: what each draw came back with.
//   node --import ./tests/fixtures/ts-loader.mjs tests/fixtures/cards-race-worker.mjs <db file> <worker no> <count> <start at ms>

import { claimCard } from '../../src/cards/claim.ts';
import { openDatabase } from '../../src/db/db.ts';

const [file, workerArg, countArg, startArg] = process.argv.slice(2);
const worker = Number(workerArg);
const count = Number(countArg);
const startAt = Number(startArg);

if (file === '--probe') {
  // can this Node run the sources at all? (the test skips when it cannot)
  process.stdout.write('ready\n');
  process.exit(0);
}

const db = openDatabase(file);
// what is tested is that no card goes to two winners, not how long a busy server makes a draw wait
db.raw.exec('PRAGMA busy_timeout = 30000');
// all the processes start together: the last milliseconds are spun, not slept
while (Date.now() < startAt - 20) await new Promise((r) => setTimeout(r, 5));
while (Date.now() < startAt) {
  /* spin */
}

const out = [];
for (let n = 0; n < count; n++) {
  const who = { ip: `10.${worker}.${n}.3`, deviceId: `w${String(worker).padStart(2, '0')}n${String(n).padStart(18, '0')}`, device: 'android' };
  try {
    const r = claimCard(db, { method: 'lucky', poolId: 1, who, nowS: Math.floor(Date.now() / 1000) });
    out.push(r.ok ? { ok: true, cardId: r.win.cardId, code: r.win.code } : { ok: false, reason: r.reason });
  } catch (e) {
    out.push({ ok: false, error: String(e) });
  }
  // a breath between two draws, so the lock passes to another process instead of staying with the first one
  await new Promise((r) => setTimeout(r, Math.random() * 3));
}
db.close();
process.stdout.write(`${JSON.stringify(out)}\n`);
