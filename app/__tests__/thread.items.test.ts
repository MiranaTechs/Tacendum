/**
 * `buildItems` and its key extractor, tested DIRECTLY for the first time
 *. This is ~210 lines of pure function that has
 * been reachable only through a mounted thread since it was written: every
 * question about a divider's slot or a list key has cost a render.
 *
 * The collision case is the one that matters most. A peer controls their own
 * msgIds and could reuse a call's cid as one; two identical keyExtractor
 * values is a VirtualizedList drawing one cell for two
 * different items.
 *
 * Falsifier (CONTRIBUTING.md:76-80): run against deliberately broken
 * predicates before it was believed — see the commit body.
 */
import type { CallLogRow, MessageRow } from '../src/db';
import type { Envelope } from '../src/envelope';
import {
  buildItems,
  callPlaceholderRow,
  threadKey,
  type ThreadItem,
} from '../src/thread/items';

const DAY = 24 * 60 * 60 * 1000;
/** A fixed midday so no case straddles a day boundary by accident. */
const T0 = Date.UTC(2026, 8, 5, 12, 0, 0);

const msg = (
  over: Partial<MessageRow> & Pick<MessageRow, 'msgId'>,
): MessageRow => ({
  peerId: 'room1',
  direction: 'in',
  body: '',
  ts: T0,
  status: 'received',
  ...over,
});

const call = (over: Partial<CallLogRow> & Pick<CallLogRow, 'cid'>): CallLogRow =>
  ({
    peerId: 'room1',
    direction: 'in',
    kind: 'audio',
    reason: null,
    startedAt: T0,
    connectedAt: null,
    endedAt: T0,
    missed: 1,
    ...over,
  }) as CallLogRow;

/** buildItems' parallel arrays, sized to the rows. */
const build = (
  rows: MessageRow[],
  over: {
    callAt?: (CallLogRow | undefined)[];
    envelopes?: (Envelope | null)[];
    unreadWindow?: { since: number; until: number } | null;
  } = {},
): ThreadItem[] =>
  buildItems(
    rows,
    over.callAt ?? rows.map(() => undefined),
    over.envelopes ?? rows.map(() => null),
    over.unreadWindow ?? null,
  );

describe('grouping is by direction, author, clock and day', () => {
  test('two inbound rows a minute apart are one group', () => {
    const items = build([
      msg({ msgId: 'm1', ts: T0 }),
      msg({ msgId: 'm2', ts: T0 + 60_000 }),
    ]);
    expect(items.map(i => [i.firstInGroup, i.lastInGroup])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  test('a gap wider than the window breaks the group', () => {
    const items = build([
      msg({ msgId: 'm1', ts: T0 }),
      msg({ msgId: 'm2', ts: T0 + 6 * 60_000 }),
    ]);
    expect(items.map(i => i.firstInGroup)).toEqual([true, true]);
  });

  test('a NEGATIVE gap from a skewed clock never groups', () => {
    // Two devices with skewed clocks produce a gap that passes any upper
    // bound; the non-negative test is what stops minutes-apart rows merging.
    const items = build([
      msg({ msgId: 'm1', ts: T0 }),
      msg({ msgId: 'm2', ts: T0 - 60_000 }),
    ]);
    expect(items.map(i => i.firstInGroup)).toEqual([true, true]);
  });

  test('in a room, two inbound rows from two PEOPLE are two groups', () => {
    const items = build([
      msg({ msgId: 'm1', authorId: 'ana' }),
      msg({ msgId: 'm2', ts: T0 + 1000, authorId: 'ben' }),
    ]);
    expect(items.map(i => i.firstInGroup)).toEqual([true, true]);
  });

  test('a direction change breaks the group; one clock label serves both', () => {
    // Groups end at every direction change, so a quick exchange inside one
    // minute would otherwise print the same label four times: the row whose
    // NEXT row reads the same clock yields its label to it.
    const items = build([
      msg({ msgId: 'm1', direction: 'in' }),
      msg({ msgId: 'm2', ts: T0 + 1000, direction: 'out' }),
    ]);
    expect(items.map(i => i.lastInGroup)).toEqual([true, true]);
    expect(items.map(i => i.showClock)).toEqual([false, true]);
  });

  test('a direction change across a minute keeps both clocks', () => {
    const items = build([
      msg({ msgId: 'm1', direction: 'in' }),
      msg({ msgId: 'm2', ts: T0 + 90_000, direction: 'out' }),
    ]);
    expect(items.map(i => i.showClock)).toEqual([true, true]);
  });

  test('a new day is marked on the first row of it, and on the first row at all', () => {
    const items = build([
      msg({ msgId: 'm1', ts: T0 }),
      msg({ msgId: 'm2', ts: T0 + DAY }),
    ]);
    expect(items.map(i => i.newDay)).toEqual([true, true]);
  });
});

describe('a system row is transparent to the group it sits beside', () => {
  test('a timer notice does not swallow its neighbour’s clock', () => {
    const timer: Envelope = { tcm: 'timer', s: 0 } as Envelope;
    const items = build(
      [
        msg({ msgId: 'm1' }),
        msg({ msgId: 'm2', ts: T0 + 1000 }),
        msg({ msgId: 'm3', ts: T0 + 2000 }),
      ],
      { envelopes: [null, timer, null] },
    );
    // m1 is last in its (broken) group and the next row prints no clock, so
    // m1 keeps its own label rather than losing it to the notice.
    expect(items[0]!.showClock).toBe(true);
    expect(items[0]!.firstInGroup).toBe(true);
    expect(items[2]!.firstInGroup).toBe(true);
  });

  test('a retracted row is a system row too', () => {
    const items = build([
      msg({ msgId: 'm1' }),
      msg({ msgId: 'm2', ts: T0 + 1000, deletedAt: T0 + 5 }),
      msg({ msgId: 'm3', ts: T0 + 2000 }),
    ]);
    expect(items[0]!.showClock).toBe(true);
    expect(items[2]!.firstInGroup).toBe(true);
  });
});

describe('calls are derived rows, never message rows', () => {
  test('the call placeholder is empty-bodied, so every envelope parse yields null', () => {
    const c = call({ cid: 'c1', startedAt: T0 + 42 });
    const placeholder = callPlaceholderRow(c);
    expect(placeholder.msgId).toBe('c1');
    expect(placeholder.body).toBe('');
    expect(placeholder.ts).toBe(T0 + 42);
    expect(placeholder.deletedAt).toBeNull();
  });

  test('the item carries the row it was handed AND the derived record', () => {
    const c1 = call({ cid: 'c1' });
    const c2 = call({ cid: 'c2', startedAt: T0 + 1 });
    const items = build(
      [callPlaceholderRow(c1), callPlaceholderRow(c2)],
      { callAt: [c1, c2] },
    );
    expect(items).toHaveLength(2);
    expect(items[0]!.call).toBe(c1);
    expect(items[1]!.call).toBe(c2);
    // Both are events, so neither joins a direction run.
    expect(items.map(i => i.firstInGroup)).toEqual([true, true]);
    expect(items.map(i => i.lastInGroup)).toEqual([true, true]);
  });

  test('a call between two messages does not swallow the earlier clock', () => {
    const c = call({ cid: 'c1', startedAt: T0 + 1000 });
    const items = build(
      [
        msg({ msgId: 'm1', ts: T0 }),
        callPlaceholderRow(c),
        msg({ msgId: 'm2', ts: T0 + 2000 }),
      ],
      { callAt: [undefined, c, undefined] },
    );
    expect(items[0]!.showClock).toBe(true);
    expect(items[2]!.firstInGroup).toBe(true);
  });
});

describe('the unread divider marks what was unread AT OPEN', () => {
  const window = { since: T0 - 1000, until: T0 + 1000 };

  test('it lands above the first unread row and counts every one of them', () => {
    const items = build(
      [
        msg({ msgId: 'old', ts: T0 - 5000, arrivedAt: T0 - 5000 }),
        msg({ msgId: 'n1', ts: T0, arrivedAt: T0 }),
        msg({ msgId: 'n2', ts: T0 + 500, arrivedAt: T0 + 500 }),
      ],
      { unreadWindow: window },
    );
    expect(items).toHaveLength(4);
    expect(items[1]!.divider).toBe(2);
    expect(items[2]!.row.msgId).toBe('n1');
  });

  test('a row that arrived WHILE the thread was open is being read, not waiting', () => {
    // Without the upper bound this grew the line
    // and scrolled away from the message the person was reading.
    const items = build(
      [msg({ msgId: 'later', ts: T0 + 9000, arrivedAt: T0 + 9000 })],
      { unreadWindow: window },
    );
    expect(items.some(i => i.divider != null)).toBe(false);
  });

  test('my own sends and relayed history are never new', () => {
    const items = build(
      [
        msg({ msgId: 'mine', direction: 'out', arrivedAt: T0 }),
        msg({ msgId: 'relayed', arrivedAt: T0, sharedBy: 'ana' }),
      ],
      { unreadWindow: window },
    );
    expect(items.some(i => i.divider != null)).toBe(false);
  });

  test('no window means no divider — none is drawn against a guess', () => {
    const items = build([msg({ msgId: 'n1', ts: T0, arrivedAt: T0 })], {
      unreadWindow: null,
    });
    expect(items.some(i => i.divider != null)).toBe(false);
  });

  test('the divider takes the day label, so the date reads above the line', () => {
    const items = build(
      [
        msg({ msgId: 'old', ts: T0 - DAY, arrivedAt: T0 - DAY }),
        msg({ msgId: 'n1', ts: T0, arrivedAt: T0 }),
      ],
      { unreadWindow: window },
    );
    expect(items[1]!.divider).toBe(1);
    expect(items[1]!.newDay).toBe(true);
    expect(items[2]!.newDay).toBe(false);
  });
});

describe('several agents answering one turn are ordinary rows', () => {
  /** A human turn in a room, then two different agents answering it. */
  const rows = [
    msg({ msgId: 'human', direction: 'out', authorId: null }),
    msg({ msgId: 'a1', ts: T0 + 1000, authorId: 'agent-a', ai: 1 }),
    msg({ msgId: 'a2', ts: T0 + 2000, authorId: 'agent-b', ai: 1 }),
  ];

  test('no line is inserted above them: one item per row, in order', () => {
    const items = build(rows);
    expect(items.map(i => i.row.msgId)).toEqual(['human', 'a1', 'a2']);
    expect(items.every(i => i.divider == null && !i.call)).toBe(true);
  });

  test('each answer keeps its own author label, as any two people would', () => {
    const items = build(rows);
    expect(items[1]!.firstInGroup).toBe(true);
    expect(items[2]!.firstInGroup).toBe(true);
  });
});

describe('threadKey gives every namespace its own space', () => {
  test('a message key carries its direction, so in and out never collide', () => {
    const item = (row: MessageRow): ThreadItem =>
      ({ row, envelope: null }) as ThreadItem;
    expect(threadKey(item(msg({ msgId: 'x', direction: 'in' })))).toBe('x:in');
    expect(threadKey(item(msg({ msgId: 'x', direction: 'out' })))).toBe('x:out');
  });

  test('a peer reusing a cid as a msgId still gets distinct keys', () => {
    const rows = [
      msg({ msgId: 'shared', direction: 'in' }),
      msg({ msgId: 'call-row', ts: T0 + 1000 }),
    ];
    const items = build(rows, {
      callAt: [undefined, call({ cid: 'shared' })],
    });
    const keys = items.map(threadKey);
    expect(keys).toEqual(['shared:in', 'call:shared']);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('every key in a mixed list is unique', () => {
    const rows = [
      msg({ msgId: 'm1', ts: T0 - DAY, arrivedAt: T0 - DAY }),
      msg({ msgId: 'm2', ts: T0, arrivedAt: T0 }),
      msg({ msgId: 'm3', ts: T0 + 1000 }),
      msg({ msgId: 'm4', ts: T0 + 2000 }),
    ];
    const items = build(rows, {
      callAt: [undefined, undefined, call({ cid: 'c9' }), undefined],
      unreadWindow: { since: T0 - 100, until: T0 + 100 },
    });
    const keys = items.map(threadKey);
    expect(keys).toContain('unread-divider');
    expect(new Set(keys).size).toBe(keys.length);
  });
});
