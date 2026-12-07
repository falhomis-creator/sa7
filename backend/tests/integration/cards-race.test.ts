// T129.1 — The draw of a free card under real contention (decision ق-11.7): several Node processes,
// each with its own connection to one database file, all drawing at the same moment. Whatever the
// order the operating system gives them, a card goes to one winner only, and the stock, the
// winners' log and what every process was told agree to the last card.
//
// The processes run the TypeScript sources themselves (tests/fixtures/ts-loader.mjs): nothing has to
// be built first. Where this Node cannot do that, the test is skipped and says so; the same rules
// are then still covered, inside one process, by tests/unit/cards-claim.test.ts.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const FIXTURES = path.resolve(import.meta.dirname, '../fixtures');
const WORKER = path.join(FIXTURES, 'cards-race-worker.mjs');
const NODE_ARGS = [...(process.features.typescript ? [] : ['--experimental-strip-types']), '--no-warnings', '--import', pathToFileURL(path.join(FIXTURES, 'ts-loader.mjs')).href, WORKER];

const probe = spawnSync(process.execPath, [...NODE_ARGS, '--probe'], { encoding: 'utf8', timeout: 30_000 });
const CAN_RUN = probe.status === 0 && probe.stdout.trim() === 'ready';
if (!CAN_RUN) console.warn(`cards-race: skipped, this Node (${process.version}) cannot run the sources in a child process: ${(probe.stderr || String(probe.error ?? '')).trim().split('\n')[0] ?? ''}`);

type Outcome = { ok: true; cardId: number; code: string } | { ok: false; reason?: string; error?: string };

function runWorker(file: string, worker: number, count: number, startAt: number): Promise<Outcome[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...NODE_ARGS, file, String(worker), String(count), String(startAt)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', reject);
    child.on('close', (status) => {
      if (status !== 0) reject(new Error(`worker ${worker} ended with ${status}: ${err.trim()}`));
      else resolve(JSON.parse(out) as Outcome[]);
    });
  });
}

describe.skipIf(!CAN_RUN)('free cards: several processes drawing at once from one database file', () => {
  let dir: string;
  let file: string;
  let db: Db;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-cards-race-'));
    file = path.join(dir, 'sa7.db');
    db = openDatabase(file);
    migrate(db);
    db.raw.exec("INSERT INTO settings (key, value) VALUES ('cards.enabled', 'true'); INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);");
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function stock(n: number): void {
    db.tx(() => {
      db.prepare('INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, ?, ?, 0, 0, 1)').run(n, n);
      const add = db.prepare('INSERT INTO cards (code, pool_id, batch_id) VALUES (?, 1, 1)');
      for (let i = 1; i <= n; i++) add.run(`RACE-${String(i).padStart(4, '0')}`);
    });
  }

  async function race(workers: number, each: number, cards: number): Promise<void> {
    stock(cards);
    const startAt = Date.now() + 2500;
    const all = await Promise.all(Array.from({ length: workers }, (_, w) => runWorker(file, w + 1, each, startAt)));
    const flat = all.flat();
    expect(flat).toHaveLength(workers * each);
    // no draw failed for a reason of the database (a lock that was not waited for, a broken constraint)
    expect(flat.filter((o) => !o.ok && o.error !== undefined)).toEqual([]);

    const won = flat.filter((o): o is Extract<Outcome, { ok: true }> => o.ok);
    const given = Math.min(cards, workers * each);
    expect(won).toHaveLength(given);
    expect(new Set(won.map((o) => o.cardId)).size).toBe(given);
    expect(new Set(won.map((o) => o.code)).size).toBe(given);
    expect(flat.filter((o) => !o.ok).map((o) => o.reason)).toEqual(Array.from({ length: workers * each - given }, () => 'empty'));

    // the database says the same: one winner per card, the oldest cards first, nothing lost
    const wins = db.prepare('SELECT w.card_id, w.ip, c.code FROM card_wins w JOIN cards c ON c.id = w.card_id ORDER BY w.id').all() as { card_id: number; ip: string; code: string }[];
    expect(wins).toHaveLength(given);
    expect(wins.map((w) => w.card_id)).toEqual(Array.from({ length: given }, (_, i) => i + 1));
    expect(wins.map((w) => w.code).sort()).toEqual(won.map((o) => o.code).sort());
    expect(db.prepare("SELECT status, COUNT(*) AS n FROM cards GROUP BY status ORDER BY status").all()).toEqual(
      cards > given ? [{ status: 'available', n: cards - given }, { status: 'won', n: given }] : [{ status: 'won', n: given }],
    );
    // every person has one card at most (each draw was a different person)
    expect((db.prepare('SELECT COUNT(DISTINCT ip) AS n FROM card_wins').get() as { n: number }).n).toBe(given);

    // for the report: how the processes took turns (not asserted: the operating system decides)
    const turns = wins.map((w) => w.ip.split('.')[1]);
    const switches = turns.filter((p, i) => i > 0 && p !== turns[i - 1]).length;
    const byProcess = [...new Set(turns)].length;
    console.log(`cards-race: ${workers} processes x ${each} draws on ${cards} cards -> ${given} winners from ${byProcess} processes, the turn passed between processes ${switches} times`);
  }

  it('8 processes, 200 draws, 10 cards: 10 winners with 10 different cards, 190 told the stock is empty', async () => {
    await race(8, 25, 10);
  }, 60_000);

  it('8 processes, 800 draws, 300 cards: every card to one winner, in the order uploaded', async () => {
    await race(8, 100, 300);
  }, 60_000);
});
