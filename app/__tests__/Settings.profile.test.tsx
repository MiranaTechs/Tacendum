/**
 * The profile card at the top of the Settings root.
 *
 * It shows the person's own photo or initials and their name or "Add a
 * name", and it opens the profile. It shows no username: the decoy carries
 * the person's name, photo and ID but no username row, so a card that read
 * that row would show one in the real workspace and none in a duress
 * session. Mounting the root therefore never reads the username row, and
 * the card a workspace with a username row draws is the card one without
 * draws.
 */
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';
import { Avatar } from '../src/ui/Avatar';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: {
      instances: Map<string, FakeDb>;
      reset: () => void;
    };
  }
).__sqlite;

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Daniel Negash',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

const USERNAME = 'daniel_n';

/**
 * A workspace file. With `username`, its identifier table holds a claimed
 * username row, the way Settings › Account › Username finds one.
 */
function seedWorkspace(name: string, username: string | null): FakeDb {
  const file: FakeDb = {
    name,
    execute: jest.fn(async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      if (s.includes('PRAGMA table_info(attachments')) {
        return { rows: [{ name: 'direction' }] };
      }
      if (s.includes('PRAGMA table_info(reactions')) {
        return { rows: [{ name: 'targetDirection' }, { name: 'reactorId' }] };
      }
      if (s.includes('PRAGMA table_info(pending_revisions')) {
        return { rows: [{ name: 'writerId' }] };
      }
      if (
        username !== null &&
        s.includes('FROM account_identifier') &&
        (params ?? []).includes('username')
      ) {
        return {
          rows: [
            {
              value: username,
              verifiedAt: 1_756_000_000_000,
              discoverable: 1,
              pendingValue: null,
              pendingRequestedAt: null,
              restoredAt: null,
              serverSince: null,
            },
          ],
        };
      }
      return { rows: [] };
    }),
    close: jest.fn(),
  };
  sqlite.instances.set(name, file);
  return file;
}

/** Did anything ask this file for its username row? */
function readUsernameRow(file: FakeDb): boolean {
  return file.execute.mock.calls.some(
    ([sql, params]) =>
      String(sql).includes('account_identifier') &&
      ((params as unknown[] | undefined) ?? []).includes('username'),
  );
}

async function render(
  props: Partial<React.ComponentProps<typeof SettingsScreen>> = {},
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen
        onOpenLinkedDevices={() => {}}
        onOpenAccountEmail={() => {}}
        {...props}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function card(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root
    .findAllByProps({ testID: 'settings-profile-card' })
    .find(node => typeof node.props.onPress === 'function')!;
}

/** The card's words, outside the avatar's own initials. */
function texts(node: ReactTestRenderer.ReactTestInstance): string[] {
  const initials = new Set(
    node.findAllByType(Avatar).flatMap(a => a.findAllByType(Text)),
  );
  return node
    .findAllByType(Text)
    .filter(n => !initials.has(n))
    .map(n => String(n.props.children));
}

/** The card as drawn: every host element under it, with its props. */
function drawn(tree: ReactTestRenderer.ReactTestRenderer): string {
  const json = tree.toJSON();
  const roots = Array.isArray(json) ? json : json ? [json] : [];
  const found: ReactTestRenderer.ReactTestRendererJSON[] = [];
  const walk = (n: ReactTestRenderer.ReactTestRendererJSON | string) => {
    if (typeof n === 'string') return;
    if (n.props.testID === 'settings-profile-card') {
      found.push(n);
      return;
    }
    (n.children ?? []).forEach(walk);
  };
  roots.forEach(walk);
  expect(found).toHaveLength(1);
  return JSON.stringify(found[0]);
}

beforeEach(async () => {
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  sqlite.reset();
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
});

test('the card is the first thing on the root: photo or initials and the name, spoken as the name alone', async () => {
  const onOpenProfile = jest.fn();
  const tree = await render({ profile: PROFILE, onOpenProfile });

  const node = card(tree);
  expect(node.findAllByType(Avatar)).toHaveLength(1);
  expect(node.findByType(Avatar).props.peerId).toBe(PROFILE.userId);
  expect(texts(node)).toEqual(['Daniel Negash']);
  expect(node.props.accessibilityRole).toBe('button');
  expect(node.props.accessibilityLabel).toBe('Daniel Negash');
  expect(node.props.accessibilityHint).toBe('Opens your profile');

  // First: every category row comes after it in reading order.
  const order = tree.root
    .findAll(
      n =>
        typeof n.props.testID === 'string' &&
        typeof n.props.onPress === 'function' &&
        (n.props.testID === 'settings-profile-card' ||
          n.props.testID.startsWith('settings-category-')),
    )
    .map(n => n.props.testID as string)
    .filter((id, i, all) => all.indexOf(id) === i);
  expect(order[0]).toBe('settings-profile-card');
  expect(order.length).toBeGreaterThan(1);

  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
  expect(onOpenProfile).toHaveBeenCalledTimes(1);
});

test('no name yet: the card says "Add a name"', async () => {
  const tree = await render({
    profile: { ...PROFILE, displayName: '' },
    onOpenProfile: jest.fn(),
  });
  expect(texts(card(tree))).toEqual(['Add a name']);
  expect(card(tree).props.accessibilityLabel).toBe('Add a name');
});

test('a workspace with a username row and one without draw the same card, and the root never reads that row', async () => {
  const read = jest.spyOn(db, 'loadUsernameIdentifier');

  // The real workspace holds a claimed username.
  const realFile = seedWorkspace('tacendum.sqlite', USERNAME);
  seedWorkspace('tacendum-decoy.sqlite', null);
  await db.initDb();
  const real = await render({ profile: PROFILE, onOpenProfile: jest.fn() });
  const realCard = drawn(real);
  expect(texts(card(real))).toEqual(['Daniel Negash']);
  expect(JSON.stringify(real.toJSON())).not.toContain(USERNAME);
  await ReactTestRenderer.act(async () => real.unmount());

  // A duress session on the decoy, which has no username row.
  await db.close();
  db.setWorkspace('decoy');
  session.setMode('duress');
  await db.initDb();
  const decoy = await render({ profile: PROFILE, onOpenProfile: jest.fn() });
  expect(drawn(decoy)).toBe(realCard);
  await ReactTestRenderer.act(async () => decoy.unmount());

  expect(read).not.toHaveBeenCalled();
  expect(readUsernameRow(realFile)).toBe(false);
  expect(readUsernameRow(sqlite.instances.get('tacendum-decoy.sqlite')!)).toBe(false);
});

test('the card is on the root only: a section does not show it', async () => {
  const tree = await render({ profile: PROFILE, onOpenProfile: jest.fn() });
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAllByProps({ testID: 'settings-category-appearance' })
      .find(n => typeof n.props.onPress === 'function')!
      .props.onPress();
  });
  expect(tree.root.findAllByProps({ testID: 'settings-profile-card' })).toHaveLength(0);
});

test('without a profile to show there is no card, and nothing is read for one', async () => {
  const read = jest.spyOn(db, 'loadUsernameIdentifier');
  const tree = await render();
  expect(tree.root.findAllByProps({ testID: 'settings-profile-card' })).toHaveLength(0);
  expect(read).not.toHaveBeenCalled();
});
