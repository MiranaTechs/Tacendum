jest.mock('../src/api', () => ({
  apiAuthChallenge: jest.fn(), apiAuth: jest.fn(), apiUploadKeys: jest.fn(),
  apiDeleteAccount: jest.fn(), apiConfirmAccount: jest.fn(),
  // The real reading of the refusal's detail, loaded when first used.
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

const MARKER = 'accountDeletion';
const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const PROFILE = { userId: USER_ID, registrationId: 7, displayName: 'Me',
  about: '', avatarB64: '', profileVersion: 1 };
type Mocks = Record<string, jest.Mock>;
let reg: typeof import('../src/registration');
let reauth: typeof import('../src/reauth');
let api: Mocks;
let db: Mocks;
let crypto: Mocks & { __keychain: Map<string, string> };
/** A fresh process: every module and mock is new, with this device's
 * secure storage carried over as given. */
function boot(durable: ReadonlyMap<string, string> = new Map([['authToken', 'old-token']])) {
  jest.resetModules();
  api = jest.requireMock('../src/api');
  db = jest.requireMock('../src/db');
  crypto = jest.requireMock('tacendum-crypto');
  reg = jest.requireActual('../src/registration');
  reauth = jest.requireActual('../src/reauth');
  jest.requireActual('../src/session').session.setMode('real');
  crypto.__keychain.clear();
  for (const [key, value] of durable) crypto.__keychain.set(key, value);
  crypto.identityPublicKey.mockResolvedValue('identity');
  crypto.hasIdentity.mockResolvedValue(true);
  db.loadProfile.mockResolvedValue(PROFILE);
  db.clearLocalState.mockImplementation(async () => { db.loadProfile.mockResolvedValue(null); });
  db.clearDecoyState.mockResolvedValue(undefined);
  api.apiAuthChallenge.mockResolvedValue({ challenge: 'challenge' });
  api.apiAuth.mockResolvedValue({ userId: USER_ID, authToken: 'renewed' });
  api.apiDeleteAccount.mockResolvedValue(undefined);
  api.apiConfirmAccount.mockResolvedValue(USER_ID);
}
/** Kill the process and start it again: only secure storage survives. */
function restart() {
  boot(new Map(crypto.__keychain));
}
beforeEach(() => boot());

test.each(['real', 'duress'] as const)('erasure withdraws %s session authority before call teardown finishes', async mode => {
  const { session } = jest.requireActual<typeof import('../src/session')>('../src/session');
  session.setMode(mode);
  session.setAccountId(USER_ID);
  const stillCurrent = session.captureIdentity();
  expect(stillCurrent()).toBe(true);

  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let finish!: () => void;
  const teardown = new Promise<void>(resolve => { finish = resolve; });
  const { endCallOnQuiesce } = jest.requireMock('../src/call');
  endCallOnQuiesce.mockImplementationOnce(() => {
    entered();
    return teardown;
  });

  const erasing = reg.deleteAccount();
  try {
    await started;
    expect(db.clearLocalState).not.toHaveBeenCalled();
    expect(stillCurrent()).toBe(false);
  } finally {
    finish();
    await erasing;
  }
});

function failure(status: number, code: string) {
  return Object.assign(new Error(code), { name: 'ApiRequestError', status, code });
}

/** `DELETE /v1/account`'s refusal for an account that still has machines, as
 * the API layer hands it over (handlers/account.ts `crewNotEmptyResult`). */
function crewRefusal(count: number) {
  return Object.assign(
    new Error(
      `this account owns a crew with ${count} adopted member${count === 1 ? '' : 's'}; ` +
        'revoke each adopted agent by its ULID (DELETE /v1/integrations/{userId}) before deleting the account',
    ),
    { name: 'ApiRequestError', status: 409, code: 'crew_not_empty' },
  );
}

const OTHER_ID = '01SYNTHET1C0THERACC0VNT00A';
const storeRequest = (userId: string | null = USER_ID) =>
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId }));
/** Every write of the deletion marker, as stored. */
const markerWrites = (): unknown[] =>
  crypto.setSecret.mock.calls
    .filter(([key]) => key === MARKER)
    .map(([, value]) => JSON.parse(String(value)));
/** Let every chained step of a started operation run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

test('failed deletion preserves data and permits later ordinary renewal', async () => {
  api.apiDeleteAccount.mockRejectedValue(new Error('offline'));
  await expect(reg.deleteAccount()).rejects.toThrow();
  expect(db.clearLocalState).not.toHaveBeenCalled();
  expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  expect(await reauth.reauthenticate('old-token')).toBe('ok');
});

test('the writing assistant keys from earlier builds are purged only after the server confirms the deletion', async () => {
  const legacy = jest.requireMock('../src/legacyAiSecrets') as Mocks;
  api.apiDeleteAccount.mockRejectedValueOnce(new Error('offline'));
  await expect(reg.deleteAccount()).rejects.toThrow();
  expect(legacy.purgeLegacyAiSecrets).not.toHaveBeenCalled();

  legacy.purgeLegacyAiSecrets.mockImplementationOnce(async () => {
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'confirmed' });
    return { failed: [] };
  });
  await reg.deleteAccount();
  expect(legacy.purgeLegacyAiSecrets).toHaveBeenCalledTimes(1);
  expect(crypto.__keychain.has(MARKER)).toBe(false);
});

test('a refused purge of those keys does not hold the deletion open', async () => {
  const legacy = jest.requireMock('../src/legacyAiSecrets') as Mocks;
  legacy.purgeLegacyAiSecrets.mockResolvedValueOnce({ failed: ['aiWriting.openai'] });
  await reg.deleteAccount();
  expect(crypto.__keychain.has(MARKER)).toBe(false);
});

test('missing bearer must prove and delete the existing ID before clearing anything', async () => {
  crypto.__keychain.delete('authToken');
  await reg.deleteAccount();
  expect(api.apiAuth).toHaveBeenCalledWith('identity', 'challenge', expect.any(String), USER_ID);
  expect(api.apiDeleteAccount).toHaveBeenCalledWith('renewed');
  expect(db.clearLocalState).toHaveBeenCalled();
});

test('expired bearer renews the same ID and retries deletion once', async () => {
  api.apiDeleteAccount.mockRejectedValueOnce(failure(401, 'unauthorized'));
  await reg.deleteAccount();
  expect(api.apiDeleteAccount.mock.calls).toEqual([['old-token'], ['renewed']]);
  expect(crypto.__keychain.has('authToken')).toBe(false);
});

test('intent is durable before DELETE and surviving cleanup failure keeps setup blocked', async () => {
  api.apiDeleteAccount.mockImplementation(async () => {
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested', userId: USER_ID });
  });
  crypto.resetProtocolState.mockRejectedValueOnce(new Error('store refused wipe'));
  await expect(reg.deleteAccount()).rejects.toThrow('account_cleanup_pending');
  expect(crypto.__keychain.has(MARKER)).toBe(true);
  expect(crypto.__keychain.has('authToken')).toBe(false);
  // A new setup must finish erasing the old identity before it can mint.
  crypto.resetProtocolState.mockRejectedValueOnce(new Error('still unwritable'));
  await expect(reg.createOrRestoreAccount({ consented: true })).rejects.toThrow('account_cleanup_pending');
  expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
});

test('confirmed deletion resumes local cleanup without a second network request', async () => {
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'confirmed', userId: USER_ID }));
  await reg.deleteAccount();
  expect(api.apiDeleteAccount).not.toHaveBeenCalled();
  expect(crypto.resetProtocolState).toHaveBeenCalled();
  expect(crypto.__keychain.has(MARKER)).toBe(false);
});

test('account deletion clears the native call owner before identity or database erasure', async () => {
  const calls = jest.requireMock('../src/call') as Mocks;
  calls.clearCallingAccount.mockImplementation(async () => {
    expect(db.clearLocalState).not.toHaveBeenCalled();
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });
  await reg.deleteAccount();
  expect(calls.clearCallingAccount).toHaveBeenCalledTimes(1);
});

test('a failed native call reset keeps setup blocked until reset succeeds', async () => {
  const calls = jest.requireMock('../src/call') as Mocks;
  calls.clearCallingAccount.mockRejectedValueOnce(new Error('native reset unavailable'));
  await expect(reg.deleteAccount()).rejects.toThrow('account_cleanup_pending');
  expect(crypto.__keychain.has(MARKER)).toBe(true);
  expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  calls.clearCallingAccount.mockResolvedValue(undefined);
  await reg.deleteAccount();
  expect(crypto.__keychain.has(MARKER)).toBe(false);
});

test('duress beginning while hangup settles preserves the real native owner', async () => {
  const calls = jest.requireMock('../src/call') as Mocks;
  calls.endCallOnQuiesce.mockImplementationOnce(async () => {
    jest.requireActual('../src/session').session.setMode('duress');
  });
  await expect(reg.deleteAccount()).rejects.toThrow();
  expect(calls.clearCallingAccount).not.toHaveBeenCalled();
  expect(db.clearLocalState).not.toHaveBeenCalled();
  expect(crypto.__keychain.has(MARKER)).toBe(true);
});

test.each([[409, 'account_gone'], [403, 'identity_tombstoned'], [409, 'account_conflict']])(
  'ambiguous signed-auth refusal %s %s preserves deletion proof until explicit local erasure', async (status, code) => {
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
  api.apiDeleteAccount.mockRejectedValue(failure(401, 'unauthorized'));
  api.apiAuth.mockRejectedValue(failure(status as number, code as string));
  await expect(reg.deleteAccount()).rejects.toThrow(code as string);
  expect(api.apiAuth).toHaveBeenCalledWith('identity', 'challenge', expect.any(String), USER_ID);
  expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  expect(crypto.__keychain.get('authToken')).toBe('old-token');
  expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
  expect(reauth.accountGone()).toBe(true);

  // The same refusal can describe a mismatched live account. Cleanup is
  // local-only and requires the separate explicit fresh-start operation.
  crypto.resetProtocolState.mockImplementationOnce(async () => {
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'local-only' });
  });
  await reg.clearGoneAccount();
  expect(crypto.__keychain.has(MARKER)).toBe(false);
});

test('a failure to persist intent prevents the destructive network request', async () => {
  crypto.setSecret.mockImplementationOnce(async () => { throw new Error('keychain unavailable'); });
  await expect(reg.deleteAccount()).rejects.toThrow();
  expect(api.apiDeleteAccount).not.toHaveBeenCalled();
  expect(db.clearLocalState).not.toHaveBeenCalled();
});

test('an offline retry of an uncertain deletion never wipes the remaining identity', async () => {
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
  api.apiDeleteAccount.mockRejectedValue(new Error('offline'));
  await expect(reg.deleteAccount()).rejects.toThrow();
  expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  expect(crypto.__keychain.has('authToken')).toBe(true);
});

test('a confirmed-marker write failure retains identity proof for the next retry', async () => {
  const write = crypto.setSecret.getMockImplementation()!;
  crypto.setSecret.mockImplementation(async (key, value) => {
    if (key === MARKER && JSON.parse(value).phase === 'confirmed') throw new Error('write refused');
    return write(key, value);
  });
  await expect(reg.deleteAccount()).rejects.toThrow('account_cleanup_pending');
  expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
  expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  expect(crypto.__keychain.get('authToken')).toBe('old-token');
});

test('a database wipe failure cannot prevent identity/token erasure or drop the retry marker', async () => {
  db.clearLocalState.mockRejectedValueOnce(new Error('database unwritable'));
  await expect(reg.deleteAccount()).rejects.toThrow('account_cleanup_pending');
  expect(crypto.resetProtocolState).toHaveBeenCalled();
  expect(crypto.__keychain.has('authToken')).toBe(false);
  expect(crypto.__keychain.has(MARKER)).toBe(true);
  await reg.deleteAccount();
  expect(crypto.__keychain.has(MARKER)).toBe(false);
});

test('duress beginning while DELETE is in flight defers all real cleanup', async () => {
  api.apiDeleteAccount.mockImplementation(async () => {
    jest.requireActual('../src/session').session.setMode('duress');
  });
  await expect(reg.deleteAccount()).rejects.toThrow('account_cleanup_pending');
  expect(db.clearLocalState).not.toHaveBeenCalled();
  expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  expect(crypto.__keychain.get('authToken')).toBe('old-token');
});

test('a lost-key reinstall can explicitly start locally fresh without claiming remote deletion', async () => {
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.__keychain.set(MARKER, '{malformed-old-intent');
  await reg.clearGoneAccount();
  expect(api.apiAuth).not.toHaveBeenCalled();
  expect(api.apiDeleteAccount).not.toHaveBeenCalled();
  expect(crypto.__keychain.has(MARKER)).toBe(false);
});

test('local fresh start refuses a live identity and every duress session', async () => {
  await expect(reg.clearGoneAccount()).rejects.toThrow('account_not_gone');
  crypto.hasIdentity.mockResolvedValue(false);
  jest.requireActual('../src/session').session.setMode('duress');
  await expect(reg.clearGoneAccount()).rejects.toThrow(/offline/);
  expect(crypto.resetProtocolState).not.toHaveBeenCalled();
});

test('reinstall clears bearer-only residue, but preserves the proof for a pending deletion', async () => {
  crypto.hasIdentity.mockResolvedValue(false);
  await reg.clearStaleInstallationCredentials();
  expect(crypto.__keychain.has('authToken')).toBe(false);
  crypto.__keychain.set('authToken', 'deletion-proof');
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
  await reg.clearStaleInstallationCredentials();
  expect(crypto.__keychain.get('authToken')).toBe('deletion-proof');
});

test('ordinary reinstall with a surviving identity preserves its bearer', async () => {
  await reg.clearStaleInstallationCredentials();
  expect(crypto.__keychain.get('authToken')).toBe('old-token');
});

describe('an account that still has machines', () => {
  /** `DELETE /v1/account`'s refusal as the API layer hands it over: status
   * 409, code `crew_not_empty`, the server's detail as the message
   * (handlers/account.ts `crewNotEmptyResult`). */
  const crewNotEmpty = (count: number) =>
    Object.assign(
      new Error(
        `this account owns a crew with ${count} adopted member${count === 1 ? '' : 's'}; ` +
          'revoke each adopted agent by its ULID (DELETE /v1/integrations/{userId}) before deleting the account',
      ),
      { name: 'ApiRequestError', status: 409, code: 'crew_not_empty' },
    );

  test('the refusal is a typed error with the count, the intent is cleared, nothing is wiped, and renewal works again', async () => {
    api.apiDeleteAccount.mockRejectedValue(crewNotEmpty(2));
    const err = await reg.deleteAccount().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(reg.CrewNotEmptyError);
    expect(err).toMatchObject({ name: 'CrewNotEmptyError', serverCount: 2 });
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(db.clearLocalState).not.toHaveBeenCalled();
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
    expect(crypto.__keychain.get('authToken')).toBe('old-token');
    expect(await reg.pendingDeletionPhase()).toBeNull();
    expect(await reauth.reauthenticate('old-token')).toBe('ok');
  });

  test('the same holds when the refusal follows a renewed bearer', async () => {
    api.apiDeleteAccount
      .mockRejectedValueOnce(failure(401, 'unauthorized'))
      .mockRejectedValueOnce(crewNotEmpty(1));
    await expect(reg.deleteAccount()).rejects.toMatchObject({
      name: 'CrewNotEmptyError',
      serverCount: 1,
    });
    expect(api.apiDeleteAccount.mock.calls).toEqual([['old-token'], ['renewed']]);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });

  test('a detail without a count still refuses, with the count unknown', async () => {
    api.apiDeleteAccount.mockRejectedValue(
      Object.assign(new Error('409'), { name: 'ApiRequestError', status: 409, code: 'crew_not_empty' }),
    );
    await expect(reg.deleteAccount()).rejects.toMatchObject({
      name: 'CrewNotEmptyError',
      serverCount: null,
    });
  });

  test('a later delete, once the machines are gone, deletes as before', async () => {
    api.apiDeleteAccount.mockRejectedValueOnce(crewNotEmpty(1));
    await expect(reg.deleteAccount()).rejects.toMatchObject({ name: 'CrewNotEmptyError' });
    await reg.deleteAccount();
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(2);
    expect(db.clearLocalState).toHaveBeenCalled();
    expect(crypto.__keychain.has(MARKER)).toBe(false);
  });
});

describe('keeping the account while a deletion waits', () => {
  test('the phase of a stored intent can be read, and none reads as none', async () => {
    expect(await reg.pendingDeletionPhase()).toBeNull();
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
    expect(await reg.pendingDeletionPhase()).toBe('requested');
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'confirmed', userId: USER_ID }));
    expect(await reg.pendingDeletionPhase()).toBe('confirmed');
  });

  // A `requested` intent also stands for a delete that was sent and whose
  // answer never came, so it is forgotten only once the server shows the
  // account still exists: the sign-in that names this user id and never
  // creates an account (`POST /v1/auth` with `userId`), answering for the
  // same id. Every other answer keeps the intent as it was.
  const requested = () =>
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));

  test('an account the server still has is kept: the intent goes, nothing else, and sign-in works again', async () => {
    requested();
    await reauth.suspendReauth();
    expect(await reg.cancelAccountDeletion()).toBe('kept');
    expect(api.apiAuth).toHaveBeenCalledWith('identity', 'challenge', expect.any(String), USER_ID);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    expect(db.clearLocalState).not.toHaveBeenCalled();
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
    // The check's own sign-in leaves this account's fresh bearer.
    expect(crypto.__keychain.get('authToken')).toBe('renewed');
    expect(await reauth.reauthenticate('renewed')).toBe('ok');
  });

  test.each([[409, 'account_gone'], [409, 'account_conflict'], [403, 'identity_tombstoned']] as const)(
    'a terminal sign-in refusal (%s %s) keeps the deletion request and prevents reopening',
    async (status, code) => {
      requested();
      api.apiAuth.mockRejectedValue(failure(status, code));
      expect(await reg.cancelAccountDeletion()).toBe('gone');
      expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
      expect(crypto.__keychain.get('authToken')).toBe('old-token');
      expect(reauth.accountGone()).toBe(true);
      expect(db.clearLocalState).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['no answer at all', () => new TypeError('Network request failed')],
    ['a server failure', () => failure(503, 'internal')],
    ['a rate limit', () => failure(429, 'rate_limited')],
  ])('%s is not proof the account exists: not kept, nothing changed', async (_label, error) => {
    requested();
    const raw = crypto.__keychain.get(MARKER);
    api.apiAuth.mockRejectedValue(error());
    expect(await reg.cancelAccountDeletion()).toBe('unchecked');
    expect(crypto.__keychain.get(MARKER)).toBe(raw);
    expect(crypto.__keychain.get('authToken')).toBe('old-token');
    expect(reauth.accountGone()).toBe(false);
    // Sign-in is as the pending deletion left it: not suspended.
    api.apiAuth.mockResolvedValue({ userId: USER_ID, authToken: 'renewed' });
    expect(await reauth.reauthenticate('old-token')).toBe('ok');
  });

  test('an answer for another account is not proof either: not kept, nothing changed', async () => {
    requested();
    api.apiAuth.mockResolvedValue({ userId: OTHER_ID, authToken: 'other' });
    expect(await reg.cancelAccountDeletion()).toBe('unchecked');
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
    expect(crypto.__keychain.get('authToken')).toBe('old-token');
  });

  test('an intent that names no account cannot be checked without risking a new account, so it is not offered and not cancelled', async () => {
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: null }));
    expect(await reg.deletionCanBeKept()).toBe(false);
    await expect(reg.cancelAccountDeletion()).rejects.toThrow('deletion_not_cancelable');
    expect(api.apiAuthChallenge).not.toHaveBeenCalled();
    expect(api.apiAuth).not.toHaveBeenCalled();
    expect(crypto.__keychain.has(MARKER)).toBe(true);
  });

  test('only a requested intent that names its account can be offered for keeping', async () => {
    expect(await reg.deletionCanBeKept()).toBe(false);
    requested();
    expect(await reg.deletionCanBeKept()).toBe(true);
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'confirmed', userId: USER_ID }));
    expect(await reg.deletionCanBeKept()).toBe(false);
  });

  test('a deletion still in flight cannot be cancelled under it', async () => {
    let finish!: () => void;
    api.apiDeleteAccount.mockImplementation(
      () => new Promise<void>(resolve => { finish = resolve; }),
    );
    const deleting = reg.deleteAccount();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await expect(reg.cancelAccountDeletion()).rejects.toThrow('deletion_not_cancelable');
    expect(api.apiAuth).not.toHaveBeenCalled();
    finish();
    await deleting;
  });

  test.each(['confirmed', 'local-only'] as const)(
    'a %s deletion cannot be cancelled: the server already deleted, or the person chose to erase',
    async phase => {
      const raw = JSON.stringify({ phase, userId: phase === 'confirmed' ? USER_ID : null });
      crypto.__keychain.set(MARKER, raw);
      await expect(reg.cancelAccountDeletion()).rejects.toThrow('deletion_not_cancelable');
      expect(crypto.__keychain.get(MARKER)).toBe(raw);
    },
  );

  test('there is nothing to cancel without an intent, and a duress session cancels nothing', async () => {
    await expect(reg.cancelAccountDeletion()).rejects.toThrow('deletion_not_cancelable');
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
    jest.requireActual('../src/session').session.setMode('duress');
    await expect(reg.cancelAccountDeletion()).rejects.toThrow(/offline/);
    expect(crypto.__keychain.has(MARKER)).toBe(true);
  });
});

describe('an unlock and the cover carry on only with a deletion this device stored', () => {
  /** The marker's first read fails; every later one answers. */
  function firstMarkerReadFails() {
    const read = crypto.getSecret.getMockImplementation()!;
    let reads = 0;
    crypto.getSecret.mockImplementation(async (key: string) => {
      if (key === MARKER && reads++ === 0) throw new Error('secure storage did not answer');
      return read(key);
    });
  }

  test('a read that fails and then one that finds nothing write, send and wipe nothing, though a live bearer is stored', async () => {
    firstMarkerReadFails();
    await expect(reg.resumeAccountDeletion()).rejects.toMatchObject({
      name: 'DeletionUnreadableError',
    });
    expect(await reg.resumeAccountDeletion()).toBe('none');
    expect(markerWrites()).toEqual([]);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(api.apiAuth).not.toHaveBeenCalled();
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    expect(db.clearLocalState).not.toHaveBeenCalled();
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
    expect(crypto.__keychain.get('authToken')).toBe('old-token');
    // Nothing is pending, so sign-in is not held either.
    expect(await reauth.reauthenticate('old-token')).toBe('ok');
  });

  test('a stored request is carried on, without asking again', async () => {
    storeRequest();
    expect(await reg.resumeAccountDeletion()).toBe('finished');
    expect(api.apiDeleteAccount).toHaveBeenCalledWith('old-token');
    expect(markerWrites()).toEqual([{ phase: 'confirmed', userId: USER_ID }]);
    expect(crypto.resetProtocolState).toHaveBeenCalled();
    expect(crypto.__keychain.has(MARKER)).toBe(false);
  });

  test('only the delete asked for in Profile writes a new request', async () => {
    expect(await reg.resumeAccountDeletion()).toBe('none');
    expect(markerWrites()).toEqual([]);
    await reg.deleteAccount();
    expect(markerWrites()).toEqual([
      { phase: 'requested', userId: USER_ID },
      { phase: 'confirmed', userId: USER_ID },
    ]);
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);
  });

  test('setup that finds a request gone by its second read writes and sends none, and signs in as usual', async () => {
    storeRequest();
    const read = crypto.getSecret.getMockImplementation()!;
    let reads = 0;
    crypto.getSecret.mockImplementation(async (key: string) => {
      if (key === MARKER && reads++ === 1) crypto.__keychain.delete(MARKER);
      return read(key);
    });
    crypto.existingKeysForUpload.mockResolvedValue({ identityKey: 'identity', registrationId: 7 });
    await reg.createOrRestoreAccount({ consented: true });
    expect(markerWrites()).toEqual([]);
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    expect(api.apiAuth).toHaveBeenCalledWith('identity', 'challenge', expect.any(String), USER_ID);
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });
});

describe('a refusal for machines leaves no armed request behind', () => {
  /** Secure storage refuses to erase the marker; hand back the repair. */
  function markerCannotBeErased(): () => void {
    const erase = crypto.deleteSecret.getMockImplementation()!;
    crypto.deleteSecret.mockImplementation(async (key: string) => {
      if (key === MARKER) throw new Error('secure storage refused');
      return erase(key);
    });
    return () => crypto.deleteSecret.mockImplementation(erase);
  }
  function markerCannotBeWritten(): void {
    const write = crypto.setSecret.getMockImplementation()!;
    crypto.setSecret.mockImplementation(async (key: string, value: string) => {
      if (key === MARKER) throw new Error('secure storage refused');
      return write(key, value);
    });
  }

  test('a request that cannot be erased is recorded as refused, and recovery after a restart sends no new DELETE', async () => {
    storeRequest();
    api.apiDeleteAccount.mockRejectedValue(crewRefusal(1));
    markerCannotBeErased();
    await expect(reg.resumeAccountDeletion()).rejects.toMatchObject({
      name: 'CrewNotEmptyError',
      serverCount: 1,
      disarmed: true,
    });
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toEqual({ phase: 'refused', userId: USER_ID });
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);

    restart();
    await expect(reg.resumeAccountDeletion()).rejects.toMatchObject({
      name: 'CrewNotEmptyError',
      disarmed: true,
    });
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(await reg.resumeAccountDeletion()).toBe('none');
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    expect(api.apiAuth).not.toHaveBeenCalled();
    expect(db.clearLocalState).not.toHaveBeenCalled();
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });

  test('a refused record that still cannot be erased stays inert: nothing is sent at any later unlock', async () => {
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'refused', userId: USER_ID }));
    markerCannotBeErased();
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(reg.resumeAccountDeletion()).rejects.toMatchObject({
        name: 'CrewNotEmptyError',
        disarmed: true,
      });
    }
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    expect(api.apiAuth).not.toHaveBeenCalled();
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'refused' });
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });

  test('when neither erasing nor recording works the request is still armed and says so, and only local disarming is retried', async () => {
    storeRequest();
    api.apiDeleteAccount.mockRejectedValue(crewRefusal(2));
    const repair = markerCannotBeErased();
    markerCannotBeWritten();
    await expect(reg.resumeAccountDeletion()).rejects.toMatchObject({
      name: 'CrewNotEmptyError',
      serverCount: 2,
      disarmed: false,
    });
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toEqual({ phase: 'requested', userId: USER_ID });
    await expect(reg.disarmRefusedDeletion()).rejects.toThrow('deletion_not_disarmed');
    repair();
    await reg.disarmRefusedDeletion();
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);
    expect(db.clearLocalState).not.toHaveBeenCalled();
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });

  test('local disarming is refused unless this process saw the refusal: a genuine request stays armed', async () => {
    storeRequest();
    await expect(reg.disarmRefusedDeletion()).rejects.toThrow('nothing_to_disarm');
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toEqual({ phase: 'requested', userId: USER_ID });
  });

  test('a new delete asked for in Profile replaces a refused record with a fresh request', async () => {
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'refused', userId: USER_ID }));
    await reg.deleteAccount();
    expect(markerWrites()).toEqual([
      { phase: 'requested', userId: USER_ID },
      { phase: 'confirmed', userId: USER_ID },
    ]);
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
  });
});

describe('"Keep my account" forgets a deletion only once GET /v1/me answers for the account', () => {
  test.each([
    ['refuses the new bearer (401)', () => api.apiConfirmAccount.mockResolvedValue(null)],
    ['fails (503)', () => api.apiConfirmAccount.mockRejectedValue(failure(503, 'internal'))],
    ['gives no answer', () =>
      api.apiConfirmAccount.mockRejectedValue(new TypeError('Network request failed'))],
    ['answers for another account', () => api.apiConfirmAccount.mockResolvedValue(OTHER_ID)],
  ])('a sign-in answering for the same ID, then GET /v1/me that %s, keeps nothing', async (_label, answer) => {
    storeRequest();
    answer();
    const raw = crypto.__keychain.get(MARKER);
    expect(await reg.cancelAccountDeletion()).toBe('unchecked');
    expect(api.apiConfirmAccount).toHaveBeenCalledWith('renewed');
    expect(crypto.__keychain.get(MARKER)).toBe(raw);
    expect(reauth.accountGone()).toBe(false);
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
  });

  test('a matching answer is the only one that forgets it', async () => {
    storeRequest();
    expect(await reg.cancelAccountDeletion()).toBe('kept');
    expect(api.apiConfirmAccount).toHaveBeenCalledWith('renewed');
    expect(crypto.__keychain.has(MARKER)).toBe(false);
  });

  /** Hold one answer until released. */
  function hold(mock: jest.Mock, value: unknown): () => void {
    let release!: () => void;
    mock.mockImplementation(
      () => new Promise(resolve => { release = () => resolve(value); }),
    );
    return () => release();
  }

  test('a relock while the sign-in is answering: no bearer written, no probe sent, nothing forgotten', async () => {
    storeRequest();
    const release = hold(api.apiAuth, { userId: USER_ID, authToken: 'renewed' });
    let current = true;
    const keeping = reg.cancelAccountDeletion({ isCurrent: () => current });
    await flush();
    expect(api.apiAuth).toHaveBeenCalled();
    current = false;
    release();
    expect(await keeping).toBe('unchecked');
    expect(crypto.__keychain.get('authToken')).toBe('old-token');
    expect(api.apiConfirmAccount).not.toHaveBeenCalled();
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
  });

  test('a relock while GET /v1/me is answering: nothing forgotten', async () => {
    storeRequest();
    const release = hold(api.apiConfirmAccount, USER_ID);
    let current = true;
    const keeping = reg.cancelAccountDeletion({ isCurrent: () => current });
    await flush();
    expect(api.apiConfirmAccount).toHaveBeenCalled();
    current = false;
    release();
    expect(await keeping).toBe('unchecked');
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
  });

  test.each(['sign-in', 'probe'] as const)(
    'duress beginning while the %s is answering writes and forgets nothing',
    async stage => {
      storeRequest();
      const release =
        stage === 'sign-in'
          ? hold(api.apiAuth, { userId: USER_ID, authToken: 'renewed' })
          : hold(api.apiConfirmAccount, USER_ID);
      const keeping = reg.cancelAccountDeletion().catch((error: unknown) => error);
      await flush();
      jest.requireActual('../src/session').session.setMode('duress');
      release();
      expect(await keeping).toMatchObject({ message: expect.stringMatching(/offline/) });
      if (stage === 'sign-in') expect(crypto.__keychain.get('authToken')).toBe('old-token');
      expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
    },
  );

  test('a Try again while Keep is checking waits for it, and sends nothing once the account is kept', async () => {
    storeRequest();
    const release = hold(api.apiConfirmAccount, USER_ID);
    const keeping = reg.cancelAccountDeletion();
    await flush();
    const retrying = reg.resumeAccountDeletion();
    await flush();
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    release();
    expect(await keeping).toBe('kept');
    expect(await retrying).toBe('none');
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    expect(db.clearLocalState).not.toHaveBeenCalled();
  });

  test('a Try again while Keep is checking carries on with the deletion when the account could not be shown live', async () => {
    storeRequest();
    let release!: () => void;
    api.apiConfirmAccount.mockImplementation(
      () => new Promise((_resolve, reject) => {
        release = () => reject(new TypeError('Network request failed'));
      }),
    );
    const keeping = reg.cancelAccountDeletion();
    await flush();
    const retrying = reg.resumeAccountDeletion();
    await flush();
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    release();
    expect(await keeping).toBe('unchecked');
    expect(await retrying).toBe('finished');
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);
  });
});

describe('a stored deletion that names no account', () => {
  test('with no bearer it cannot be finished, and erasing this device instead sends nothing', async () => {
    storeRequest(null);
    crypto.__keychain.delete('authToken');
    await expect(reg.resumeAccountDeletion()).rejects.toMatchObject({
      name: 'DeletionCannotSignInError',
    });
    crypto.resetProtocolState.mockImplementationOnce(async () => {
      expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toEqual({ phase: 'local-only', userId: null });
    });
    await reg.clearGoneAccount();
    expect(crypto.resetProtocolState).toHaveBeenCalled();
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(api.apiAuthChallenge).not.toHaveBeenCalled();
    expect(api.apiAuth).not.toHaveBeenCalled();
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
  });

  test('a stored bearer the server refuses leaves the same way out', async () => {
    storeRequest(null);
    api.apiDeleteAccount.mockRejectedValue(failure(401, 'unauthorized'));
    await expect(reg.resumeAccountDeletion()).rejects.toMatchObject({
      name: 'DeletionCannotSignInError',
    });
    await reg.clearGoneAccount();
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(api.apiAuthChallenge).not.toHaveBeenCalled();
    expect(api.apiAuth).not.toHaveBeenCalled();
    // Only the request the server refused, before the choice.
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);
  });

  test('while a stored bearer may still work, erasing this device is refused', async () => {
    storeRequest(null);
    api.apiDeleteAccount.mockRejectedValue(new TypeError('Network request failed'));
    await expect(reg.resumeAccountDeletion()).rejects.toBeInstanceOf(TypeError);
    await expect(reg.clearGoneAccount()).rejects.toThrow('account_not_gone');
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });

  test('a deletion that names its account never takes this way out', async () => {
    storeRequest(USER_ID);
    crypto.__keychain.delete('authToken');
    api.apiAuth.mockRejectedValue(new TypeError('Network request failed'));
    await expect(reg.resumeAccountDeletion()).rejects.toBeInstanceOf(TypeError);
    await expect(reg.clearGoneAccount()).rejects.toThrow('account_not_gone');
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });
});

describe('setup meets a stored deletion the server refused for machines', () => {
  test('a refused record whose erase keeps failing does not stop setup from signing the same account back in', async () => {
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'refused', userId: USER_ID }));
    const erase = crypto.deleteSecret.getMockImplementation()!;
    crypto.deleteSecret.mockImplementation(async (key: string) => {
      if (key === MARKER) throw new Error('secure storage refused');
      return erase(key);
    });
    crypto.existingKeysForUpload.mockResolvedValue({ identityKey: 'identity', registrationId: 7 });
    const profile = await reg.createOrRestoreAccount({ consented: true });
    expect(profile.userId).toBe(USER_ID);
    expect(api.apiDeleteAccount).not.toHaveBeenCalled();
    expect(api.apiAuth).toHaveBeenCalledWith('identity', 'challenge', expect.any(String), USER_ID);
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });

  test('a stored request refused now is disarmed, and setup signs the same account back in', async () => {
    storeRequest();
    api.apiDeleteAccount.mockRejectedValue(crewRefusal(1));
    crypto.existingKeysForUpload.mockResolvedValue({ identityKey: 'identity', registrationId: 7 });
    const profile = await reg.createOrRestoreAccount({ consented: true });
    expect(profile.userId).toBe(USER_ID);
    expect(api.apiDeleteAccount).toHaveBeenCalledTimes(1);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
  });

  test('a refusal this device could not record still stops setup', async () => {
    storeRequest();
    api.apiDeleteAccount.mockRejectedValue(crewRefusal(1));
    const erase = crypto.deleteSecret.getMockImplementation()!;
    crypto.deleteSecret.mockImplementation(async (key: string) => {
      if (key === MARKER) throw new Error('secure storage refused');
      return erase(key);
    });
    const write = crypto.setSecret.getMockImplementation()!;
    crypto.setSecret.mockImplementation(async (key: string, value: string) => {
      if (key === MARKER) throw new Error('secure storage refused');
      return write(key, value);
    });
    await expect(reg.createOrRestoreAccount({ consented: true })).rejects.toMatchObject({
      name: 'CrewNotEmptyError',
      disarmed: false,
    });
    expect(api.apiAuth).not.toHaveBeenCalled();
  });
});
