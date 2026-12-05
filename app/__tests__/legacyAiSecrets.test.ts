/**
 * Earlier builds kept a writing assistant's two provider keys and its
 * preference in secure storage. The purge deletes all three by name on every
 * launch: each delete is attempted even after another one fails, a failure
 * is reported as a value and never thrown, and nothing native is called
 * outside a real session.
 */
import * as crypto from 'tacendum-crypto';
import { LEGACY_AI_SECRET_NAMES, purgeLegacyAiSecrets } from '../src/legacyAiSecrets';
import { session } from '../src/session';

const keychain = (crypto as unknown as { __keychain: Map<string, string> })
  .__keychain;
const deleteSecret = crypto.deleteSecret as jest.Mock;

beforeEach(() => {
  keychain.clear();
  deleteSecret.mockClear();
  session.setMode('real');
});

afterEach(() => {
  session.setMode('real');
});

test('the three names are the ones earlier builds wrote', () => {
  expect([...LEGACY_AI_SECRET_NAMES]).toEqual([
    'aiWriting.openai',
    'aiWriting.anthropic',
    'aiWriting.external',
  ]);
});

test('all three stored values are deleted and nothing else is touched', async () => {
  for (const name of LEGACY_AI_SECRET_NAMES) keychain.set(name, 'stored-fixture');
  keychain.set('authToken', 'bearer-fixture');

  await expect(purgeLegacyAiSecrets()).resolves.toEqual({ failed: [] });

  for (const name of LEGACY_AI_SECRET_NAMES) expect(keychain.has(name)).toBe(false);
  expect(keychain.get('authToken')).toBe('bearer-fixture');
  expect(deleteSecret.mock.calls.map(([name]) => name)).toEqual([
    ...LEGACY_AI_SECRET_NAMES,
  ]);
});

test('names that were never stored delete cleanly', async () => {
  await expect(purgeLegacyAiSecrets()).resolves.toEqual({ failed: [] });
  expect(deleteSecret).toHaveBeenCalledTimes(3);
});

test('a refused delete is reported and the remaining names are still deleted', async () => {
  for (const name of LEGACY_AI_SECRET_NAMES) keychain.set(name, 'stored-fixture');
  deleteSecret.mockImplementationOnce(async () => {
    throw new Error('controlled native refusal');
  });

  await expect(purgeLegacyAiSecrets()).resolves.toEqual({
    failed: ['aiWriting.openai'],
  });

  expect(keychain.has('aiWriting.openai')).toBe(true);
  expect(keychain.has('aiWriting.anthropic')).toBe(false);
  expect(keychain.has('aiWriting.external')).toBe(false);
});

test('every delete refused: still resolves, never throws', async () => {
  for (let i = 0; i < 3; i += 1) {
    deleteSecret.mockImplementationOnce(async () => {
      throw new Error('controlled native refusal');
    });
  }
  await expect(purgeLegacyAiSecrets()).resolves.toEqual({
    failed: [...LEGACY_AI_SECRET_NAMES],
  });
  expect(deleteSecret).toHaveBeenCalledTimes(3);
});

test('a duress session makes no native call and deletes nothing', async () => {
  for (const name of LEGACY_AI_SECRET_NAMES) keychain.set(name, 'stored-fixture');
  session.setMode('duress');

  const result = await purgeLegacyAiSecrets();

  expect(deleteSecret).not.toHaveBeenCalled();
  expect(result.failed).toEqual([...LEGACY_AI_SECRET_NAMES]);
  for (const name of LEGACY_AI_SECRET_NAMES) expect(keychain.has(name)).toBe(true);
});

test('a session that turns to duress mid-purge begins no further delete', async () => {
  for (const name of LEGACY_AI_SECRET_NAMES) keychain.set(name, 'stored-fixture');
  deleteSecret.mockImplementationOnce(async (key: string) => {
    keychain.delete(key);
    session.setMode('duress');
  });

  const result = await purgeLegacyAiSecrets();

  expect(deleteSecret).toHaveBeenCalledTimes(1);
  expect(result.failed).toEqual(['aiWriting.anthropic', 'aiWriting.external']);
  expect(keychain.has('aiWriting.openai')).toBe(false);
  expect(keychain.has('aiWriting.anthropic')).toBe(true);
});
