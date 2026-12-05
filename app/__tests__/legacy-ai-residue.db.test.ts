/**
 * Records an agent left in the four tables builds up to 34 kept for it
 * (approval requests, work events, per-agent state, notification
 * preferences). This build has no reader or writer for them, so the first
 * open of a workspace after the upgrade clears what those rows hold, notes
 * which contacts they named, and then deletes them. The open never fails
 * because of it, nothing else in the file changes, and an open after that
 * reads once and writes nothing.
 *
 * Run against Node's real SQLite engine, bound under the recording op-sqlite
 * mock, because every property here is about rows on disk.
 */
import * as db from '../src/db';

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  exec(sql: string): void;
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
  __sqlite: { reset: () => void; opened: string[] };
};

const REAL = 'tacendum.sqlite';
const DECOY = 'tacendum-decoy.sqlite';
const RETIRED = [
  'approvals',
  'ai_work_events',
  'ai_agent_state',
  'ai_notify_preferences',
] as const;

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const AGENT = pad('01AGENTA');
const AGENT_B = pad('01AGENTB');
const AGENT_C = pad('01AGENTC');
const PERSON = pad('01PERS0N');
const EARLIER = pad('01EARLIER');
const AT = 1_800_000_000_000;

const engines: Engine[] = [];
/** Every statement the app ran, in order, per file. */
const ran = new Map<string, string[]>();
/** A statement matching this pattern rejects, `times` times. */
const failing = { on: null as RegExp | null, times: 0 };

function bindEngine(name: string): Engine {
  const engine = new DatabaseSync(':memory:');
  engines.push(engine);
  ran.set(name, []);
  const instance = sqlite.open({ name });
  instance.execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
    const text = String(sql);
    ran.get(name)!.push(text);
    if (failing.on?.test(text) && failing.times > 0) {
      failing.times--;
      throw new Error('SQLITE_IOERR');
    }
    const args = (params ?? []).map(value => (value === undefined ? null : value));
    const rows = engine.prepare(text).all(...args);
    const changes = engine.prepare('SELECT changes() AS c').all()[0]!.c as number;
    return { rows, rowsAffected: changes };
  });
  return engine;
}

const q = (engine: Engine, sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);

const count = (engine: Engine, table: string): number =>
  q(engine, `SELECT COUNT(*) AS n FROM ${table}`)[0]!.n as number;

const totalChanges = (engine: Engine): number =>
  q(engine, 'SELECT total_changes() AS n')[0]!.n as number;

const legacyIds = (engine: Engine): unknown =>
  q(engine, `SELECT value FROM profile WHERE key = ?`, db.LEGACY_AGENT_PEER_IDS_KEY)
    .map(row => JSON.parse(row.value as string))[0];

/** Every table but the four retired ones, row by row. */
function snapshot(engine: Engine): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  const tables = q(
    engine,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).map(row => row.name as string);
  for (const table of tables) {
    if ((RETIRED as readonly string[]).includes(table)) continue;
    out[table] = q(engine, `SELECT * FROM "${table}" ORDER BY rowid`);
  }
  return out;
}

/** Rows an earlier build wrote for its agents, and the ordinary rows around
 * them that must come through untouched. */
function seedWorkspace(engine: Engine): void {
  engine.exec(`
    INSERT INTO profile (key, value) VALUES ('userId', '${ME}'), ('displayName', 'Me');
    INSERT INTO chats (peerId, displayName, lastMessageAt, lastMessageText, createdAt)
      VALUES ('${AGENT}', 'Example Agent', ${AT}, 'Done.', ${AT}),
             ('${PERSON}', 'Ana', ${AT}, 'Hello', ${AT});
    INSERT INTO messages (msgId, peerId, direction, body, ts, status)
      VALUES ('${pad('01MSGA')}', '${AGENT}', 'in', 'Done.', ${AT}, 'received'),
             ('${pad('01MSGB')}', '${PERSON}', 'in', 'Hello', ${AT}, 'received');
    INSERT INTO ai_task_templates (peerId, name, prompt, createdAt, updatedAt)
      VALUES ('${AGENT}', 'Weekly check', 'List what changed this week.', ${AT}, ${AT});
    INSERT INTO machine_peers (peerId, learnedAt) VALUES ('${AGENT}', ${AT});
    INSERT INTO revoked_machine_peers (peerId, revokedAt) VALUES ('${AGENT_B}', ${AT});
    INSERT INTO agent_consent (peerId, state, decidedAt) VALUES ('${AGENT_C}', 'refused', ${AT});
    INSERT INTO sibling_machine_peers (agentId, deviceUserId, updatedAt)
      VALUES ('${AGENT_B}', '${pad('01MYPAD')}', ${AT});

    INSERT INTO approvals
      (peerId, q, wireMsgId, kind, payload, payloadBytes, ttlSec, sessionTag,
       verbs, ts, arrivedAt, state, answerVerb, settledAt, workJson, workReceivedAt)
      VALUES
      ('${AGENT}', '${pad('01QA')}', '${pad('01WA')}', 'exec', 'git push --force origin main', 28,
       600, 's-1a2b', '["approve","deny"]', ${AT}, ${AT}, 'pending', NULL, NULL,
       '{"provider":"codex","context":{"availability":"captured","capturedAt":1,"repository":"example/project"}}', ${AT}),
      ('${AGENT}', '${pad('01QB')}', '${pad('01WB')}', 'file', '--- a/notes.txt\n+++ b/notes.txt', 30,
       600, NULL, '["approve","deny"]', ${AT}, ${AT}, 'answered', 'approve', ${AT + 5}, NULL, NULL),
      ('${AGENT_B}', '${pad('01QC')}', '${pad('01WC')}', 'exec', 'rm -rf build', 12,
       600, NULL, '["approve","deny"]', ${AT}, ${AT}, 'lapsed', NULL, ${AT + 9}, NULL, NULL);
    INSERT INTO ai_work_events
      (peerId, eventId, wireMsgId, provider, event, project, projectReceivedAt,
       requestId, runTag, originKind, sourceRef, workJson, contextJson,
       contextReceivedAt, sourceAt, displayAt, timeTrusted, receivedAt)
      VALUES
      ('${AGENT}', '${pad('01EVA')}', '${pad('01MSGA')}', 'codex', 'turn-complete', 'example-project', ${AT},
       '${pad('01QA')}', 's-1a2b', 'message', '${pad('01MSGA')}', '{"leftover":true}',
       '{"availability":"captured","capturedAt":1,"resultSummary":"The check passed."}', ${AT},
       ${AT}, ${AT}, 1, ${AT});
    INSERT INTO ai_agent_state
      (peerId, provider, project, projectReceivedAt, projectWireMsgId, projectOriginKind,
       capabilitiesJson, capabilitiesReceivedAt, contextJson, contextReceivedAt,
       contextWireMsgId, contextOriginKind, usageJson, usageReceivedAt,
       lastSourceAt, lastDisplayAt, lastTimeTrusted, lastReceivedAt)
      VALUES
      ('${AGENT_B}', 'claude', 'example-project', ${AT}, '${pad('01MSGC')}', 'message',
       '{"notifications":true,"approvals":true,"tasks":true}', ${AT},
       '{"availability":"captured","capturedAt":1,"branch":"feature/example"}', ${AT},
       '${pad('01MSGC')}', 'message',
       '[{"source":"local-budget","unit":"turns","period":"session","observedAt":1,"remaining":3}]', ${AT},
       ${AT}, ${AT}, 1, ${AT});
    INSERT INTO ai_notify_preferences
      (peerId, effectiveRoutine, pendingQ, requestedRoutine, requestedAt, acknowledgedAt)
      VALUES ('${AGENT_C}', 'quiet', NULL, NULL, NULL, ${AT});
  `);
}

/** What each retired row holds besides its keys, peer id, labels and times. */
function retiredContent(engine: Engine): Row[] {
  return [
    ...q(engine, `SELECT payload, workJson FROM approvals ORDER BY peerId, q`),
    ...q(
      engine,
      `SELECT project, projectReceivedAt, requestId, runTag, workJson, contextJson,
              contextReceivedAt
       FROM ai_work_events ORDER BY peerId, eventId`,
    ),
    ...q(
      engine,
      `SELECT project, projectReceivedAt, projectWireMsgId, projectOriginKind,
              capabilitiesJson, capabilitiesReceivedAt, contextJson, contextReceivedAt,
              contextWireMsgId, contextOriginKind, usageJson, usageReceivedAt
       FROM ai_agent_state ORDER BY peerId`,
    ),
  ];
}

const CLEARED = [
  { payload: '', workJson: null },
  { payload: '', workJson: null },
  { payload: '', workJson: null },
  {
    project: null,
    projectReceivedAt: null,
    requestId: null,
    runTag: null,
    workJson: '{}',
    contextJson: null,
    contextReceivedAt: null,
  },
  {
    project: null,
    projectReceivedAt: null,
    projectWireMsgId: null,
    projectOriginKind: null,
    capabilitiesJson: null,
    capabilitiesReceivedAt: null,
    contextJson: null,
    contextReceivedAt: null,
    contextWireMsgId: null,
    contextOriginKind: null,
    usageJson: null,
    usageReceivedAt: null,
  },
];

/** Open the workspace once (a fresh file), seed it, and close it again, so
 * the next open is the first one after the upgrade. */
async function seededWorkspace(name = REAL): Promise<Engine> {
  db.setWorkspace(name === REAL ? 'real' : 'decoy');
  const engine = bindEngine(name);
  await db.initDb();
  seedWorkspace(engine);
  await db.close();
  ran.set(name, []);
  return engine;
}

const writesTo = (name: string, table: string): string[] =>
  (ran.get(name) ?? []).filter(s =>
    new RegExp(`^\\s*(?:DELETE FROM|UPDATE|INSERT[^(]*INTO)\\s+${table}\\b`).test(s),
  );

beforeEach(async () => {
  await db.close();
  sqlite.__sqlite.reset();
  engines.length = 0;
  ran.clear();
  failing.on = null;
  failing.times = 0;
});

afterEach(async () => {
  await db.close();
  for (const engine of engines) engine.close();
});

describe('the first open after the upgrade', () => {
  it('empties the four tables, notes the contacts they named, and changes nothing else', async () => {
    const engine = await seededWorkspace();
    const before = snapshot(engine);

    await db.initDb();

    for (const table of RETIRED) expect(count(engine, table)).toBe(0);
    expect(legacyIds(engine)).toEqual([AGENT, AGENT_B, AGENT_C].sort());
    const after = snapshot(engine);
    const legacyRow = { key: db.LEGACY_AGENT_PEER_IDS_KEY, value: JSON.stringify([AGENT, AGENT_B, AGENT_C].sort()) };
    expect(after.profile).toEqual([...before.profile!, legacyRow]);
    expect({ ...after, profile: [] }).toEqual({ ...before, profile: [] });
    // Saved prompts in particular are never touched.
    expect(after.ai_task_templates).toEqual(before.ai_task_templates);
    expect(after.ai_task_templates).toHaveLength(1);
  });

  it('adds the contacts to any noted before, sorted and without repeats', async () => {
    const engine = await seededWorkspace();
    q(
      engine,
      `INSERT INTO profile (key, value) VALUES (?, ?)`,
      db.LEGACY_AGENT_PEER_IDS_KEY,
      JSON.stringify([EARLIER, AGENT]),
    );

    await db.initDb();

    expect(legacyIds(engine)).toEqual([AGENT, AGENT_B, AGENT_C, EARLIER].sort());
  });

  it('notes the contacts before it deletes anything, and clears content before both', async () => {
    await seededWorkspace();
    await db.initDb();
    const sql = ran.get(REAL)!;
    const firstClear = sql.findIndex(s => /^\s*UPDATE (approvals|ai_work_events|ai_agent_state)\b/.test(s));
    const firstRead = sql.findIndex(s => /SELECT DISTINCT peerId FROM/.test(s));
    const note = sql.findIndex(s => /INSERT OR REPLACE INTO profile/.test(s));
    const firstDelete = sql.findIndex(s => /^\s*DELETE FROM/.test(s));
    expect(firstClear).toBeGreaterThanOrEqual(0);
    expect(firstClear).toBeLessThan(firstRead);
    expect(firstRead).toBeLessThan(note);
    expect(note).toBeLessThan(firstDelete);
    expect(sql.filter(s => /^\s*DELETE FROM/.test(s))).toEqual(
      RETIRED.map(table => `DELETE FROM ${table}`),
    );
    expect(sql.some(s => /DROP TABLE/.test(s))).toBe(false);
  });

  it('a file whose approval table predates the work columns is cleared the same way', async () => {
    db.setWorkspace('real');
    const engine = bindEngine(REAL);
    engine.exec(`
      CREATE TABLE approvals (
        peerId TEXT NOT NULL, q TEXT NOT NULL, wireMsgId TEXT NOT NULL,
        kind TEXT NOT NULL, payload TEXT NOT NULL, payloadBytes INTEGER NOT NULL,
        ttlSec INTEGER NOT NULL, sessionTag TEXT, verbs TEXT NOT NULL,
        ts INTEGER NOT NULL, arrivedAt INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending'
          CHECK (state IN ('pending','answered','lapsed')),
        answerVerb TEXT, settledAt INTEGER, PRIMARY KEY (peerId, q));
      INSERT INTO approvals
        (peerId, q, wireMsgId, kind, payload, payloadBytes, ttlSec, verbs, ts, arrivedAt)
        VALUES ('${AGENT}', '${pad('01QA')}', '${pad('01WA')}', 'exec', 'make release', 12,
                600, '["approve","deny"]', ${AT}, ${AT});
    `);

    await db.initDb();

    expect(count(engine, 'approvals')).toBe(0);
    expect(legacyIds(engine)).toEqual([AGENT]);
  });
});

describe('every later open', () => {
  it('reads once and writes nothing', async () => {
    const engine = await seededWorkspace();
    await db.initDb();
    await db.close();
    ran.set(REAL, []);
    const changes = totalChanges(engine);
    const before = snapshot(engine);

    await db.initDb();

    expect(totalChanges(engine)).toBe(changes);
    expect(snapshot(engine)).toEqual(before);
    const sql = ran.get(REAL)!;
    expect(sql.filter(s => /^\s*(DROP TABLE|DELETE FROM)/m.test(s))).toEqual([]);
    for (const table of [...RETIRED, 'profile']) expect(writesTo(REAL, table)).toEqual([]);
    expect(sql.filter(s => /EXISTS \(SELECT 1 FROM approvals\)/.test(s))).toHaveLength(1);
  });

  it('a fresh workspace writes nothing for these tables and notes nobody', async () => {
    db.setWorkspace('real');
    const engine = bindEngine(REAL);

    await db.initDb();

    const sql = ran.get(REAL)!;
    expect(sql.filter(s => /^\s*(DROP TABLE|DELETE FROM)/m.test(s))).toEqual([]);
    for (const table of [...RETIRED, 'profile']) expect(writesTo(REAL, table)).toEqual([]);
    expect(legacyIds(engine)).toBeUndefined();
    expect(q(engine, `SELECT COUNT(*) AS n FROM profile`)[0]!.n).toBe(0);
  });
});

describe('the decoy workspace', () => {
  it('is cleared the same way, and the real file is never opened', async () => {
    const engine = await seededWorkspace(DECOY);
    const before = snapshot(engine);

    await db.initDb();

    for (const table of RETIRED) expect(count(engine, table)).toBe(0);
    expect(legacyIds(engine)).toEqual([AGENT, AGENT_B, AGENT_C].sort());
    expect({ ...snapshot(engine), profile: [] }).toEqual({ ...before, profile: [] });
    expect(sqlite.__sqlite.opened).not.toContain(REAL);
  });
});

describe('when a step fails, the workspace still opens', () => {
  it('a failed delete: the open resolves, and the next open finishes the purge', async () => {
    const engine = await seededWorkspace();
    failing.on = /^DELETE FROM ai_work_events$/;
    failing.times = 1;

    await expect(db.initDb()).resolves.toBeUndefined();
    expect(count(engine, 'approvals')).toBe(0);
    expect(count(engine, 'ai_work_events')).toBe(1);
    expect(count(engine, 'ai_agent_state')).toBe(1);
    expect(count(engine, 'ai_notify_preferences')).toBe(1);
    expect(retiredContent(engine)).toEqual(CLEARED.slice(3));
    // The open is usable: an ordinary read answers.
    await expect(db.getChat(PERSON)).resolves.toMatchObject({ peerId: PERSON });

    await db.close();
    await expect(db.initDb()).resolves.toBeUndefined();
    for (const table of RETIRED) expect(count(engine, table)).toBe(0);
    expect(legacyIds(engine)).toEqual([AGENT, AGENT_B, AGENT_C].sort());
  });

  it('a failed note of the contacts: no row is deleted, and none keeps its content', async () => {
    const engine = await seededWorkspace();
    const before = snapshot(engine);
    failing.on = /INSERT OR REPLACE INTO profile/;
    failing.times = 1;

    await expect(db.initDb()).resolves.toBeUndefined();

    expect(count(engine, 'approvals')).toBe(3);
    expect(count(engine, 'ai_work_events')).toBe(1);
    expect(count(engine, 'ai_agent_state')).toBe(1);
    expect(count(engine, 'ai_notify_preferences')).toBe(1);
    expect(retiredContent(engine)).toEqual(CLEARED);
    // The rows keep what names them: their peer ids, keys, labels and times.
    expect(q(engine, `SELECT peerId, q, kind, state FROM approvals ORDER BY peerId, q`)).toEqual([
      { peerId: AGENT, q: pad('01QA'), kind: 'exec', state: 'pending' },
      { peerId: AGENT, q: pad('01QB'), kind: 'file', state: 'answered' },
      { peerId: AGENT_B, q: pad('01QC'), kind: 'exec', state: 'lapsed' },
    ]);
    expect(legacyIds(engine)).toBeUndefined();
    expect(snapshot(engine)).toEqual(before);
    expect(ran.get(REAL)!.filter(s => /^\s*DELETE FROM/.test(s))).toEqual([]);
  });

  it('a request still pending loses its command line too, and every approval keeps its times', async () => {
    const engine = await seededWorkspace();
    const times = (): Row[] =>
      q(
        engine,
        `SELECT peerId, q, state, sessionTag, arrivedAt, settledAt FROM approvals ORDER BY peerId, q`,
      );
    const timesBefore = times();
    expect(timesBefore[0]).toMatchObject({ state: 'pending', settledAt: null });
    // The note fails, so the rows stay where the content clear can be seen.
    failing.on = /INSERT OR REPLACE INTO profile/;
    failing.times = 1;

    await db.initDb();

    expect(q(engine, `SELECT payload, workJson FROM approvals WHERE state = 'pending'`)).toEqual([
      { payload: '', workJson: null },
    ]);
    expect(times()).toEqual(timesBefore);
  });

  it('after a failed note, the next open notes the contacts and finishes the purge, writing no content again', async () => {
    const engine = await seededWorkspace();
    failing.on = /INSERT OR REPLACE INTO profile/;
    failing.times = 1;
    await db.initDb();
    expect(count(engine, 'approvals')).toBe(3);
    await db.close();
    const changes = totalChanges(engine);

    await db.initDb();

    for (const table of RETIRED) expect(count(engine, table)).toBe(0);
    expect(legacyIds(engine)).toEqual([AGENT, AGENT_B, AGENT_C].sort());
    // One note written and six rows deleted; the clears found nothing left
    // to empty.
    expect(totalChanges(engine) - changes).toBe(1 + 6);
  });

  it('a stored note that does not read as a list counts as none and is overwritten', async () => {
    for (const damaged of ['{"not":"a list"}', 'not json', '"01ONE"', '[1, "", null]']) {
      await db.close();
      sqlite.__sqlite.reset();
      const engine = await seededWorkspace();
      q(
        engine,
        `INSERT INTO profile (key, value) VALUES (?, ?)`,
        db.LEGACY_AGENT_PEER_IDS_KEY,
        damaged,
      );

      await expect(db.initDb()).resolves.toBeUndefined();

      for (const table of RETIRED) expect(count(engine, table)).toBe(0);
      expect(legacyIds(engine)).toEqual([AGENT, AGENT_B, AGENT_C].sort());
    }
  });

  it('the stored note is read the same way by every reader', () => {
    expect(db.parseLegacyAgentPeerIds(JSON.stringify([AGENT, '', 7, AGENT_B]))).toEqual([
      AGENT,
      AGENT_B,
    ]);
    for (const damaged of [undefined, null, 3, '', 'not json', '{}', '"x"']) {
      expect(db.parseLegacyAgentPeerIds(damaged)).toEqual([]);
    }
  });

  it('a failed clear on one table does not stop the note or the deletes', async () => {
    const engine = await seededWorkspace();
    failing.on = /^\s*UPDATE approvals SET payload/;
    failing.times = 1;

    await expect(db.initDb()).resolves.toBeUndefined();

    for (const table of RETIRED) expect(count(engine, table)).toBe(0);
    expect(legacyIds(engine)).toEqual([AGENT, AGENT_B, AGENT_C].sort());
  });

  it('a failed first read: the open resolves and nothing is written', async () => {
    const engine = await seededWorkspace();
    failing.on = /EXISTS \(SELECT 1 FROM approvals\)/;
    failing.times = 1;

    await expect(db.initDb()).resolves.toBeUndefined();

    expect(count(engine, 'approvals')).toBe(3);
    expect(retiredContent(engine)[0]).toMatchObject({ payload: 'git push --force origin main' });
    expect(legacyIds(engine)).toBeUndefined();
  });
});

describe('records that arrive after the open', () => {
  /** One row per retired table for each of two contacts. */
  function seedTwoContacts(engine: Engine): void {
    for (const peerId of [AGENT, PERSON]) {
      engine.exec(`
        INSERT INTO approvals
          (peerId, q, wireMsgId, kind, payload, payloadBytes, ttlSec, verbs, ts, arrivedAt)
          VALUES ('${peerId}', '${pad('01Q')}', '${pad('01W')}', 'exec', 'ls', 2, 600,
                  '["approve","deny"]', ${AT}, ${AT});
        INSERT INTO ai_work_events
          (peerId, eventId, wireMsgId, provider, event, originKind, workJson,
           sourceAt, displayAt, timeTrusted, receivedAt)
          VALUES ('${peerId}', '${pad('01EV')}', '${pad('01W')}', 'codex', 'turn-complete',
                  'profile', '{}', ${AT}, ${AT}, 1, ${AT});
        INSERT INTO ai_agent_state
          (peerId, provider, lastSourceAt, lastDisplayAt, lastTimeTrusted, lastReceivedAt)
          VALUES ('${peerId}', 'codex', ${AT}, ${AT}, 1, ${AT});
        INSERT INTO ai_notify_preferences (peerId, effectiveRoutine) VALUES ('${peerId}', 'all');
      `);
    }
  }
  const peersIn = (engine: Engine): Record<string, unknown[]> =>
    Object.fromEntries(
      RETIRED.map(table => [
        table,
        q(engine, `SELECT peerId FROM ${table} ORDER BY peerId`).map(r => r.peerId),
      ]),
    );
  const onlyPerson = Object.fromEntries(RETIRED.map(table => [table, [PERSON]]));

  beforeEach(async () => {
    db.setWorkspace('real');
  });

  it('deleting a conversation removes that contact’s rows from all four tables, and only theirs', async () => {
    const engine = bindEngine(REAL);
    await db.initDb();
    await db.upsertChat(AGENT, 'Example Agent');
    seedTwoContacts(engine);
    await db.deleteChat(AGENT);
    expect(peersIn(engine)).toEqual(onlyPerson);
  });

  it('blocking removes that contact’s rows from all four tables, and only theirs', async () => {
    const engine = bindEngine(REAL);
    await db.initDb();
    seedTwoContacts(engine);
    await db.blockPeer(AGENT, AT);
    expect(peersIn(engine)).toEqual(onlyPerson);
  });

  it('a recorded disconnect removes that machine’s rows from all four tables, and only theirs', async () => {
    const engine = bindEngine(REAL);
    await db.initDb();
    seedTwoContacts(engine);
    await db.recordMachineRevoked(AGENT, AT);
    expect(peersIn(engine)).toEqual(onlyPerson);
  });
});
