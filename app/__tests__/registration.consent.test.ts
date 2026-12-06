jest.mock('../src/api', () => ({
  apiAuthChallenge: jest.fn(), apiAuth: jest.fn(), apiUploadKeys: jest.fn(),
  apiDeleteAccount: jest.fn(), apiConfirmAccount: jest.fn(),
  crewCountFromDetail: (detail: string) =>
    jest.requireActual('../src/api').crewCountFromDetail(detail),
}));
export {};
jest.mock('../src/db', () => ({
  loadProfile: jest.fn(), saveProfile: jest.fn(), clearLocalState: jest.fn(),
  clearDecoyState: jest.fn(),
}));
jest.mock('../src/call', () => ({
  endCallOnQuiesce: jest.fn(async () => undefined), disposeGroupCall: jest.fn(), quiesceCallMetrics: jest.fn(),
  clearCallingAccount: jest.fn(async () => undefined),
  bindCallingAccount: jest.fn(async () => undefined),
}));
jest.mock('../src/messaging', () => ({
  ...jest.requireActual('../src/reauth'), messaging: { stop: jest.fn() },
}));
jest.mock('../src/lock', () => ({ clearAll: jest.fn(async () => undefined) }));
jest.mock('../src/legacyAiSecrets', () => ({
  purgeLegacyAiSecrets: jest.fn(async () => ({ failed: [] })),
}));

/**
 * The consent of record, re-checked at the call that creates an account.
 *
 * The set-up screen arms its button only with the consent box ticked, and
 * checks the box again after the notification question. This is the last
 * check: `createOrRestoreAccount` makes no key, calls nobody and writes
 * nothing for a device without a profile unless its caller states that the
 * person consented. The one caller without that statement is the launch's
 * repair of an existing account whose sign-in token went missing; it finds a
 * profile, so it signs that same account back in, as before.
 */

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const PROFILE = { userId: USER_ID, registrationId: 7, displayName: 'Me',
  about: '', avatarB64: '', profileVersion: 1 };
const KEYS = { identityKey: 'identity', registrationId: 7 };
type Mocks = Record<string, jest.Mock>;
let reg: typeof import('../src/registration');
let api: Mocks;
let db: Mocks;
let crypto: Mocks & { __keychain: Map<string, string> };

beforeEach(() => {
  jest.resetModules();
  api = jest.requireMock('../src/api');
  db = jest.requireMock('../src/db');
  crypto = jest.requireMock('tacendum-crypto');
  reg = jest.requireActual('../src/registration');
  jest.requireActual('../src/session').session.setMode('real');
  crypto.__keychain.clear();
  for (const fn of [...Object.values(api), ...Object.values(db)]) {
    if (jest.isMockFunction(fn)) fn.mockReset();
  }
  crypto.generateAndStoreKeys.mockReset().mockResolvedValue(KEYS);
  crypto.existingKeysForUpload.mockReset().mockResolvedValue(KEYS);
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.setSecret.mockClear();
  db.loadProfile.mockResolvedValue(null);
  db.saveProfile.mockResolvedValue(undefined);
  api.apiAuthChallenge.mockResolvedValue({ challenge: 'challenge' });
  api.apiAuth.mockResolvedValue({ userId: USER_ID, authToken: 'token' });
  api.apiUploadKeys.mockResolvedValue(undefined);
});

afterAll(() => {
  (jest.requireMock('tacendum-crypto') as Mocks).hasIdentity.mockResolvedValue(false);
});

/** Nothing was made, sent or written. */
function expectNothingDone(): void {
  expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
  expect(crypto.existingKeysForUpload).not.toHaveBeenCalled();
  expect(api.apiAuthChallenge).not.toHaveBeenCalled();
  expect(api.apiAuth).not.toHaveBeenCalled();
  expect(api.apiUploadKeys).not.toHaveBeenCalled();
  expect(db.saveProfile).not.toHaveBeenCalled();
  expect(crypto.setSecret).not.toHaveBeenCalled();
}

describe('a device with no account', () => {
  it('creates nothing when the caller states no consent', async () => {
    await expect(reg.createOrRestoreAccount()).rejects.toMatchObject({
      name: 'ConsentRequiredError',
    });
    expectNothingDone();
  });

  it('creates nothing when the statement says the box is not ticked', async () => {
    await expect(reg.createOrRestoreAccount({ consented: false })).rejects.toMatchObject({
      name: 'ConsentRequiredError',
    });
    expectNothingDone();
  });

  it('takes nothing but an explicit true as consent', async () => {
    const loose = { consented: 'yes' } as unknown as { consented: boolean };
    await expect(reg.createOrRestoreAccount(loose)).rejects.toMatchObject({
      name: 'ConsentRequiredError',
    });
    expectNothingDone();
  });

  it('creates the account when the caller states the box was ticked', async () => {
    const profile = await reg.createOrRestoreAccount({ consented: true });
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(api.apiUploadKeys).toHaveBeenCalledWith('token', KEYS);
    expect(profile).toMatchObject({ userId: USER_ID, displayName: '', profileVersion: 0 });
    expect(db.saveProfile).toHaveBeenCalledWith(profile);
  });

  it('refuses before the key is made when the profile is gone by the second read', async () => {
    // A profile the first read saw, gone by the read that decides what to
    // mint: without a statement of consent nothing may be created from here.
    db.loadProfile.mockResolvedValueOnce(PROFILE).mockResolvedValue(null);
    await expect(reg.createOrRestoreAccount()).rejects.toMatchObject({
      name: 'ConsentRequiredError',
    });
    expectNothingDone();
  });

  it('fails closed when the profile cannot be read', async () => {
    db.loadProfile.mockRejectedValue(new Error('unreadable'));
    await expect(reg.createOrRestoreAccount()).rejects.toThrow('unreadable');
    expectNothingDone();
  });
});

describe('a device that holds an account', () => {
  it('signs the same account back in without a statement, minting nothing', async () => {
    crypto.hasIdentity.mockResolvedValue(true);
    db.loadProfile.mockResolvedValue(PROFILE);
    const profile = await reg.createOrRestoreAccount();
    expect(profile.userId).toBe(USER_ID);
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    expect(api.apiAuth).toHaveBeenCalledWith('identity', 'challenge', expect.any(String), USER_ID);
  });
});

describe('the last check, immediately before the identity is made', () => {
  it('a person who stopped asking gets nothing made, sent or written', async () => {
    await expect(
      reg.createOrRestoreAccount({ consented: true, stillWanted: () => false }),
    ).rejects.toMatchObject({ name: 'SetUpAbandonedError' });
    expectNothingDone();
  });

  it('is asked after the read that decides what to make, and before the key is made', async () => {
    const stillWanted = jest.fn(async () => true);
    await reg.createOrRestoreAccount({ consented: true, stillWanted });
    expect(stillWanted).toHaveBeenCalledTimes(1);
    const asked = stillWanted.mock.invocationCallOrder[0]!;
    expect(crypto.hasIdentity.mock.invocationCallOrder.at(-1)!).toBeLessThan(asked);
    expect(asked).toBeLessThan(crypto.generateAndStoreKeys.mock.invocationCallOrder[0]!);
    expect(asked).toBeLessThan(api.apiAuthChallenge.mock.invocationCallOrder[0]!);
  });

  it('an answer that changes while it is being asked for is the answer that counts', async () => {
    let answer!: (yes: boolean) => void;
    const pending = reg.createOrRestoreAccount({
      consented: true,
      stillWanted: () =>
        new Promise<boolean>(resolve => {
          answer = resolve;
        }),
    });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    answer(false);
    await expect(pending).rejects.toMatchObject({ name: 'SetUpAbandonedError' });
    expectNothingDone();
  });
});

describe('one registration at a time', () => {
  it('a second call starts only once the first has settled, and then reads what the first left', async () => {
    let releaseRead!: (present: boolean) => void;
    crypto.hasIdentity.mockReturnValueOnce(
      new Promise<boolean>(resolve => {
        releaseRead = resolve;
      }),
    );
    const first = reg.createOrRestoreAccount({ consented: true });
    const second = reg.createOrRestoreAccount({ consented: true });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    // The second has not so much as read the profile while the first runs.
    const readsWhileFirstRuns = db.loadProfile.mock.calls.length;
    expect(crypto.hasIdentity).toHaveBeenCalledTimes(1);

    // The first makes the account; the second then finds it and makes none.
    db.saveProfile.mockImplementation(async (row: unknown) => {
      db.loadProfile.mockResolvedValue(row);
      crypto.hasIdentity.mockResolvedValue(true);
    });
    releaseRead(false);
    await first;
    await second;
    expect(db.loadProfile.mock.calls.length).toBeGreaterThan(readsWhileFirstRuns);
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(crypto.existingKeysForUpload).toHaveBeenCalledTimes(1);
  });

  it('a first call that fails does not stop the next one', async () => {
    api.apiAuthChallenge.mockRejectedValueOnce(new Error('offline'));
    await expect(reg.createOrRestoreAccount({ consented: true })).rejects.toThrow('offline');
    await expect(reg.createOrRestoreAccount({ consented: true })).resolves.toMatchObject({
      userId: USER_ID,
    });
  });
});

describe('what a registration says it did', () => {
  it('a device with no profile: the account was created', async () => {
    const outcome = await reg.registerAccount({ consented: true });
    expect(outcome.created).toBe(true);
    expect(outcome.profile).toMatchObject({ userId: USER_ID, profileVersion: 0 });
  });

  it('a device that holds a profile: the account was restored, its profile handed back as it was', async () => {
    crypto.hasIdentity.mockResolvedValue(true);
    db.loadProfile.mockResolvedValue(PROFILE);
    const outcome = await reg.registerAccount({ consented: true });
    expect(outcome.created).toBe(false);
    expect(outcome.profile).toEqual(PROFILE);
  });

  it('an identity with no profile beside it: signed in with a rebuilt profile, but not created by this call, since the account may already have people who talk to it', async () => {
    crypto.hasIdentity.mockResolvedValue(true);
    const outcome = await reg.registerAccount({ consented: true });
    expect(outcome.created).toBe(false);
    expect(outcome.profile).toMatchObject({ userId: USER_ID, displayName: '', profileVersion: 0 });
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    expect(db.saveProfile).toHaveBeenCalledWith(outcome.profile);
  });
});

describe('a key this app run made', () => {
  it('a key made by an earlier call that failed before any profile was saved counts as created on the next call', async () => {
    api.apiAuthChallenge.mockRejectedValueOnce(new Error('offline'));
    await expect(reg.registerAccount({ consented: true })).rejects.toThrow('offline');
    expect(db.saveProfile).not.toHaveBeenCalled();
    crypto.hasIdentity.mockResolvedValue(true);
    const outcome = await reg.registerAccount({ consented: true });
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(crypto.existingKeysForUpload).toHaveBeenCalledTimes(1);
    expect(outcome.created).toBe(true);
  });

  it('a key found on the next call that is not the one this run made is not created', async () => {
    api.apiAuthChallenge.mockRejectedValueOnce(new Error('offline'));
    await expect(reg.registerAccount({ consented: true })).rejects.toThrow('offline');
    crypto.hasIdentity.mockResolvedValue(true);
    crypto.existingKeysForUpload.mockResolvedValue({ ...KEYS, identityKey: 'another' });
    const outcome = await reg.registerAccount({ consented: true });
    expect(outcome.created).toBe(false);
  });

  it('once a profile was saved for that key, a later adoption of it in the same run is not created', async () => {
    expect((await reg.registerAccount({ consented: true })).created).toBe(true);
    crypto.hasIdentity.mockResolvedValue(true);
    db.loadProfile.mockResolvedValue(null);
    const outcome = await reg.registerAccount({ consented: true });
    expect(outcome.created).toBe(false);
  });

  it('a deletion that finishes in the same run forgets the key', async () => {
    api.apiAuthChallenge.mockRejectedValueOnce(new Error('offline'));
    await expect(reg.registerAccount({ consented: true })).rejects.toThrow('offline');
    db.loadProfile.mockResolvedValueOnce(PROFILE);
    crypto.__keychain.set('authToken', 'token');
    api.apiDeleteAccount.mockResolvedValue(undefined);
    db.clearLocalState.mockResolvedValue(undefined);
    db.clearDecoyState.mockResolvedValue(undefined);
    await reg.deleteAccount();
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);
    crypto.hasIdentity.mockResolvedValue(true);
    db.loadProfile.mockResolvedValue(null);
    const outcome = await reg.registerAccount({ consented: true });
    expect(outcome.created).toBe(false);
  });
});
