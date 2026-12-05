/**
 * Saved prompts: what a person saved for an agent in builds up to 34. This
 * build writes none; it lists the stored ones for reading and deletes one on
 * request. Deleting or blocking the conversation and wiping the device's data
 * still remove them; disconnecting the agent keeps them, so a person can read
 * what they wrote after the agent is gone. The first open's clean-up of the
 * agent tables never touches them.
 *
 * The real app SQL runs against isolated in-memory SQLite engines. No
 * application database file or relay is opened.
 */
import * as db from '../src/db';

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => Engine;
};

interface FakeDb {
  execute: jest.Mock;
}
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open: (options: { name: string }) => FakeDb;
  __sqlite: { reset: () => void };
};

const PEER = '01JREQUESTPEER000000000001';
const OTHER = '01JREQUESTPEER000000000002';
const NOW = 1_800_000_000_000;

const engines: Engine[] = [];
let realEngine: Engine;

function promptCount(engine: Engine, peerId?: string): number {
  const rows = peerId
    ? engine
        .prepare('SELECT COUNT(*) AS c FROM ai_task_templates WHERE peerId = ?')
        .all(peerId)
    : engine.prepare('SELECT COUNT(*) AS c FROM ai_task_templates').all();
  return rows[0]!.c as number;
}

/** A saved prompt as an earlier build stored it. Returns its local id. */
function storePrompt(
  engine: Engine,
  peerId: string,
  name: string,
  prompt: string,
  at: number,
): number {
  engine
    .prepare(
      `INSERT INTO ai_task_templates (peerId, name, prompt, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .all(peerId, name, prompt, at, at);
  return engine.prepare('SELECT last_insert_rowid() AS id').all()[0]!.id as number;
}

function bindEngine(name: string): Engine {
  const engine = new DatabaseSync(':memory:');
  engines.push(engine);
  const instance = sqlite.open({ name });
  instance.execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
    const args = (params ?? []).map(value => (value === undefined ? null : value));
    const rows = engine.prepare(String(sql)).all(...args);
    const changes = engine.prepare('SELECT changes() AS c').all()[0]!.c as number;
    return { rows, rowsAffected: changes };
  });
  return engine;
}

beforeEach(async () => {
  await db.close();
  sqlite.__sqlite.reset();
  db.setWorkspace('real');
  engines.length = 0;
  realEngine = bindEngine('tacendum.sqlite');
  await db.initDb();
  await db.upsertChat(PEER, 'Example Agent');
  await db.upsertChat(OTHER, 'Other Agent');
});

afterEach(async () => {
  await db.close();
  for (const engine of engines) engine.close();
});

test('lists every saved prompt newest edit first, with the conversation names', async () => {
  await db.setLocalName(PEER, 'My agent');
  const first = storePrompt(realEngine, PEER, 'Weekly check', 'List what changed.', NOW);
  const second = storePrompt(realEngine, PEER, 'Privacy', 'Inspect privacy boundaries.', NOW + 2);
  const other = storePrompt(realEngine, OTHER, 'Other', 'Review another project.', NOW + 1);

  await expect(db.listSavedPrompts()).resolves.toEqual([
    {
      id: second,
      peerId: PEER,
      name: 'Privacy',
      prompt: 'Inspect privacy boundaries.',
      updatedAt: NOW + 2,
      displayName: 'Example Agent',
      localName: 'My agent',
    },
    {
      id: other,
      peerId: OTHER,
      name: 'Other',
      prompt: 'Review another project.',
      updatedAt: NOW + 1,
      displayName: 'Other Agent',
      localName: null,
    },
    {
      id: first,
      peerId: PEER,
      name: 'Weekly check',
      prompt: 'List what changed.',
      updatedAt: NOW,
      displayName: 'Example Agent',
      localName: 'My agent',
    },
  ]);
});

test('deleting a saved prompt removes exactly that one', async () => {
  const first = storePrompt(realEngine, PEER, 'One', 'First prompt.', NOW);
  const second = storePrompt(realEngine, PEER, 'Two', 'Second prompt.', NOW + 1);
  const other = storePrompt(realEngine, OTHER, 'Three', 'Third prompt.', NOW + 2);

  await expect(db.deleteSavedPrompt(first)).resolves.toBe(true);
  await expect(db.deleteSavedPrompt(first)).resolves.toBe(false);
  for (const bad of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(db.deleteSavedPrompt(bad)).resolves.toBe(false);
  }
  expect((await db.listSavedPrompts()).map(row => row.id)).toEqual([other, second]);
});

test('delete, block and local wipe remove a contact’s saved prompts; a disconnect keeps them', async () => {
  storePrompt(realEngine, PEER, 'Delete me', 'Review deletion.', NOW);
  storePrompt(realEngine, OTHER, 'Keep me', 'Review the other agent.', NOW);
  await db.deleteChat(PEER);
  expect(promptCount(realEngine, PEER)).toBe(0);
  expect(promptCount(realEngine, OTHER)).toBe(1);

  await db.upsertChat(PEER, 'Example Agent again');
  storePrompt(realEngine, PEER, 'Block me', 'Review blocking.', NOW + 1);
  await db.blockPeer(PEER, NOW + 2);
  expect(promptCount(realEngine, PEER)).toBe(0);

  await db.unblockPeer(PEER);
  storePrompt(realEngine, PEER, 'Still here', 'Read me after the disconnect.', NOW + 3);
  await db.recordMachineRevoked(PEER, NOW + 4);
  expect(promptCount(realEngine, PEER)).toBe(1);

  await db.clearLocalState();
  expect(promptCount(realEngine)).toBe(0);
});

test('a disconnected machine’s saved prompts are still listed, and so is a prompt with no conversation', async () => {
  const kept = storePrompt(realEngine, PEER, 'Still here', 'Read me later.', NOW);
  await db.recordMachineRevoked(PEER, NOW + 1);
  await expect(db.listSavedPrompts()).resolves.toMatchObject([
    { id: kept, peerId: PEER, name: 'Still here', displayName: 'Example Agent' },
  ]);

  // A prompt whose contact has no conversation row on this device still
  // shows, without a name.
  const orphan = storePrompt(realEngine, '01JREQUESTPEER000000000009', 'Orphan', 'No chat row.', NOW + 2);
  await expect(db.listSavedPrompts()).resolves.toMatchObject([
    { id: orphan, name: 'Orphan', displayName: null, localName: null },
    { id: kept },
  ]);
});

test('the first open after the upgrade never touches saved prompts', async () => {
  storePrompt(realEngine, PEER, 'Weekly check', 'List what changed.', NOW);
  realEngine
    .prepare(
      `INSERT INTO approvals
         (peerId, q, wireMsgId, kind, payload, payloadBytes, ttlSec, verbs, ts, arrivedAt)
       VALUES (?, '01JREQUESTQ000000000000001', '01JREQUESTW000000000000001', 'exec',
               'ls', 2, 600, '["approve","deny"]', ?, ?)`,
    )
    .all(PEER, NOW, NOW);
  const before = realEngine.prepare('SELECT * FROM ai_task_templates ORDER BY id').all();

  await db.close();
  await db.initDb();

  expect(realEngine.prepare('SELECT COUNT(*) AS c FROM approvals').all()[0]!.c).toBe(0);
  expect(realEngine.prepare('SELECT * FROM ai_task_templates ORDER BY id').all()).toEqual(before);
});

test('keeps the real and decoy workspace saved prompts isolated', async () => {
  storePrompt(realEngine, PEER, 'Real prompt', 'Only the real workspace may read this.', NOW);

  await db.close();
  db.setWorkspace('decoy');
  const decoyEngine = bindEngine('tacendum-decoy.sqlite');
  await db.initDb();
  await expect(db.listSavedPrompts()).resolves.toEqual([]);
  storePrompt(decoyEngine, PEER, 'Decoy prompt', 'Only the decoy workspace may read this.', NOW);

  expect(promptCount(realEngine, PEER)).toBe(1);
  expect(promptCount(decoyEngine, PEER)).toBe(1);
  await expect(db.listSavedPrompts()).resolves.toMatchObject([{ name: 'Decoy prompt' }]);
});
