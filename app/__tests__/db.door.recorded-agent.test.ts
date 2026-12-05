/**
 * WHETHER A RING IS FROM AN AI AGENT, ASKED BEFORE ANY UNLOCK.
 *
 * A call answered from the lock screen after the app was killed is restored
 * before anyone has unlocked, through the one door the database opens for
 * that press. The records that make an account an AI agent here sit behind
 * the unlock like everything else, so the door has one reader for them:
 * `isRecordedAgentForRing(peerId)`, a yes or a no about the one account the
 * ring is from.
 *  - yes for each of the three records: this device's machine record, a
 *    linked device's machine list, a live sharing grant;
 *  - no for a person, and no for a grant that was withdrawn;
 *  - it reads the real workspace's file before any unlock, writes nothing,
 *    and a read that fails throws, so a caller can treat it as unknown;
 *  - once a duress unlock has declared itself, it reaches the decoy's file,
 *    as every reader on that door does, and so answers no.
 *
 * Against the real engine: the mocked op-sqlite connection for the real
 * file is rebound to Node's real SQLite.
 */
import * as db from '../src/db';

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  exec(sql: string): void;
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => Engine;
};
interface FakeDb {
  execute: jest.Mock;
}
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open: (o: { name: string }) => FakeDb;
  __sqlite: { reset: () => void; instances: Map<string, FakeDb> };
};

let engine: Engine;
const q = (sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);
const totalChanges = (): number =>
  engine.prepare('SELECT total_changes() AS n').all()[0]!.n as number;

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const MACHINE = pad('01MACH1NE');
const SIBLINGS = pad('01S1BMACH1NE');
const GRANTED = pad('01GRANTED');
const WITHDRAWN = pad('01W1THDRAWN');
const PERSON = pad('01PERS0N');
const MY_DEVICE = pad('01MYPAD');

/** The statements the real file received from this point on. */
function since(): () => string[] {
  const real = sqlite.open({ name: 'tacendum.sqlite' });
  const mark = real.execute.mock.calls.length;
  return () => real.execute.mock.calls.slice(mark).map(c => String(c[0]));
}

beforeEach(async () => {
  await db.close();
  sqlite.__sqlite.reset();
  db.setWorkspace('real');
  engine = new DatabaseSync(':memory:');
  sqlite
    .open({ name: 'tacendum.sqlite' })
    .execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!
        .c as number;
      return { rows, rowsAffected: changes };
    });
  // A phone that has been used: its schema and records are on disk.
  await db.initDb();
  q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, MACHINE);
  q(
    `INSERT INTO sibling_machine_peers (agentId, deviceUserId, updatedAt) VALUES (?, ?, 1)`,
    SIBLINGS,
    MY_DEVICE,
  );
  q(`INSERT INTO agent_consent (peerId, state, decidedAt) VALUES (?, 'consented', 1)`, GRANTED);
  q(`INSERT INTO agent_consent (peerId, state, decidedAt) VALUES (?, 'refused', 1)`, WITHDRAWN);
  // Then the app is killed: nothing has been unlocked since.
  await db.close();
});

afterEach(async () => {
  await db.close();
  db.setWorkspace('real');
  engine.close();
});

test('before any unlock the records behind it stay shut', async () => {
  await expect(db.listRecognisedAgents()).rejects.toThrow('database is closed');
});

test.each([
  ['this device’s machine record', MACHINE],
  ['a linked device’s machine list', SIBLINGS],
  ['a live sharing grant', GRANTED],
])('a ring from an account named by %s: yes, before any unlock', async (_label, id) => {
  expect(await db.isRecordedAgentForRing(id)).toBe(true);
});

test.each([
  ['a person', PERSON],
  ['an agent whose grant was withdrawn', WITHDRAWN],
])('a ring from %s: no', async (_label, id) => {
  expect(await db.isRecordedAgentForRing(id)).toBe(false);
});

test('it reads the real workspace’s file once and writes nothing', async () => {
  const issued = since();
  const before = totalChanges();
  expect(await db.isRecordedAgentForRing(MACHINE)).toBe(true);
  expect(await db.isRecordedAgentForRing(PERSON)).toBe(false);
  const statements = issued();
  expect(statements).toHaveLength(2);
  for (const sql of statements) expect(sql.trimStart().startsWith('SELECT')).toBe(true);
  expect(totalChanges()).toBe(before);
  expect(sqlite.__sqlite.instances.has('tacendum-decoy.sqlite')).toBe(false);
});

test('a read that fails throws, so the answer is unknown rather than "a person"', async () => {
  engine.exec('DROP TABLE agent_consent');
  await expect(db.isRecordedAgentForRing(PERSON)).rejects.toThrow();
});

test('once a duress unlock has declared itself, it reaches the decoy and answers no', async () => {
  db.beginUnlock('decoy');
  expect(await db.isRecordedAgentForRing(MACHINE)).toBe(false);
  const decoy = sqlite.__sqlite.instances.get('tacendum-decoy.sqlite');
  expect(decoy?.execute.mock.calls.some(c => String(c[0]).includes('machine_peers'))).toBe(true);
});
