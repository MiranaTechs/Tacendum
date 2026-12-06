/**
 * Settings' Old AI connections in a duress session looks and answers exactly
 * as it does in a real session with nothing recorded, so its presence and
 * its answers say nothing about which session is open: the same plain empty
 * state, the same ID form, and the same visible result for an ID, for text
 * that holds none, and for the user's own ID. In a duress session it reads
 * none of the records and asks the server nothing.
 *
 * The real model over the suite's recording database, which answers every
 * read with nothing: a real person with nothing recorded.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as api from '../src/api';
import * as db from '../src/db';
import { session } from '../src/session';
import { LegacyAgentsSection } from '../src/ui/LegacyAgentsSection';

const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: { reset: () => void };
  }
).__sqlite;
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
};

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const AGENT = pad('01AGENT');

const PROFILE: db.ProfileRow = {
  userId: ME,
  registrationId: 7,
  displayName: 'Me',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

/** Every read the section's lists are made from. */
const READS = [
  'listMachineRecords',
  'listRecognisedAgents',
  'listPossibleMachines',
  'listConsentedAgents',
  'listSavedPrompts',
  'listMachinePeers',
  'listGroups',
] as const;

let withdrawRequest: jest.SpyInstance;
let reads: jest.SpyInstance[];

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  crypto.__keychain.set('authToken', 'token-1');
  jest.spyOn(db, 'loadProfile').mockResolvedValue(PROFILE);
  withdrawRequest = jest.spyOn(api, 'apiConsentDelete').mockResolvedValue(undefined);
  reads = READS.map(read => jest.spyOn(db, read));
});

afterEach(async () => {
  jest.restoreAllMocks();
  session.setMode('real');
  await db.close();
});

async function render(mode: 'real' | 'duress'): Promise<ReactTestRenderer.ReactTestRenderer> {
  session.setMode(mode);
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<LegacyAgentsSection />);
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function host(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const found = tree.root.findAll(n => n.props.testID === id && typeof n.type === 'string');
  if (found.length === 0) throw new Error(`no host element ${id}`);
  return found[0]!;
}

/** Type into the ID form and send it. */
async function submit(tree: ReactTestRenderer.ReactTestRenderer, text: string) {
  await ReactTestRenderer.act(async () => {
    host(tree, 'legacy-withdraw-id-input').props.onChangeText(text);
  });
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n => n.props.testID === 'legacy-withdraw-id-submit' && typeof n.props.onPress === 'function',
      )[0]!
      .props.onPress();
  });
  await ReactTestRenderer.act(async () => {});
}

/** What the screen draws, as text: every element, prop and string, without
 * the handler functions, which differ by identity alone. */
async function screenIn(mode: 'real' | 'duress', input?: string): Promise<string> {
  const tree = await render(mode);
  if (input !== undefined) await submit(tree, input);
  const drawn = JSON.stringify(tree.toJSON());
  await ReactTestRenderer.act(async () => tree.unmount());
  return drawn;
}

test('the section a duress session draws is the one a real person with nothing recorded sees', async () => {
  const real = await screenIn('real');
  for (const read of reads) read.mockClear();
  const duress = await screenIn('duress');
  expect(duress).toBe(real);
  expect(real).toContain('Nothing left to disconnect.');
  expect(real).toContain('Turn off sharing by ID');
  // The duress session read none of the records.
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

test.each([
  ['an ID', AGENT, 'Sharing with this account is off.'],
  ['text that holds no ID', 'not an id', 'That isn’t a Tacendum ID. Check it and try again.'],
  ['the user’s own ID', ME, 'That’s your own Tacendum ID.'],
] as const)('the ID form answers %s the same way in both sessions', async (_label, input, sentence) => {
  const real = await screenIn('real', input);
  const realRequests = withdrawRequest.mock.calls.length;
  for (const read of reads) read.mockClear();
  withdrawRequest.mockClear();

  const duress = await screenIn('duress', input);
  expect(duress).toBe(real);
  expect(duress).toContain(sentence);
  // The duress session asked the server nothing and read no record.
  expect(withdrawRequest).not.toHaveBeenCalled();
  for (const read of reads) expect(read).not.toHaveBeenCalled();
  // The real session did ask, for an ID that could be withdrawn.
  expect(realRequests).toBe(input === AGENT ? 1 : 0);
});
