/**
 * The colour theme on Android. React Native's `Settings` is iOS-only, so the
 * choice is kept by the SharedPreferences accessor (`TacendumAppearance`)
 * that keeps the appearance choice, under its own key, and answers it the
 * same two ways: the `initialLook` constant rides on the module object before
 * the bundle runs, so the first frame is already in the stored colour theme;
 * `getLook()` is the asynchronous fallback for a build where the constant is
 * absent, and its answer is announced to subscribers when it lands. A choice
 * made in this session beats an answer that arrives late, either way. With
 * nothing stored, or a value that is not one of the two, the app is blue.
 */

// A module, so its names do not meet the other test files' in one script scope.
export {};

jest.mock('react-native/Libraries/Utilities/Platform', () => ({
  __esModule: true,
  default: {
    OS: 'android',
    select: (spec: Record<string, unknown>) =>
      'android' in spec
        ? spec.android
        : 'native' in spec
          ? spec.native
          : spec.default,
    Version: 35,
    isTesting: true,
  },
}));

// The real RN Settings module throws at require in jest. Mocked observable,
// so "never touches Settings" is an assertion.
jest.mock('react-native/Libraries/Settings/Settings', () => ({
  __esModule: true,
  default: { get: jest.fn(() => null), set: jest.fn() },
}));

type AppearanceModule = typeof import('../src/appearance');

interface AccessorMock {
  getAppearance: jest.Mock;
  setAppearance: jest.Mock;
  getLook?: jest.Mock;
  setLook?: jest.Mock;
  initialAppearance?: string;
  initialLook?: string;
}

/** A fresh module with the accessor installed before the import, the load
 * order on a device, where the native module precedes the bundle. */
function loadAppearance(
  accessor: AccessorMock | null,
  nativeAppearance?: { setColorScheme: jest.Mock },
): { appearance: AppearanceModule; settingsSet: jest.Mock } {
  jest.resetModules();
  const rn = require('react-native') as {
    NativeModules: Record<string, unknown>;
  };
  if (accessor) {
    rn.NativeModules.TacendumAppearance = accessor;
  } else {
    delete rn.NativeModules.TacendumAppearance;
  }
  if (nativeAppearance) {
    rn.NativeModules.Appearance = nativeAppearance;
  } else {
    delete rn.NativeModules.Appearance;
  }
  const settings = (
    jest.requireMock('react-native/Libraries/Settings/Settings') as {
      default: { set: jest.Mock };
    }
  ).default;
  return {
    appearance: require('../src/appearance') as AppearanceModule,
    settingsSet: settings.set,
  };
}

/** The accessor with NO look constant: the asynchronous path alone. */
function accessorWith(storedLook: Promise<string>): AccessorMock {
  return {
    getAppearance: jest.fn(async () => ''),
    setAppearance: jest.fn(async () => undefined),
    getLook: jest.fn(() => storedLook),
    setLook: jest.fn(async () => undefined),
  };
}

/** The accessor a shipped build presents: the constant carries the stored
 * colour theme, and the asynchronous read agrees with it. */
function accessorBooting(storedLook: string): AccessorMock {
  return {
    getAppearance: jest.fn(async () => ''),
    setAppearance: jest.fn(async () => undefined),
    getLook: jest.fn(async () => storedLook),
    setLook: jest.fn(async () => undefined),
    initialAppearance: '',
    initialLook: storedLook,
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

test('the boot snapshot is the stored colour theme when the constant is there', async () => {
  const accessor = accessorBooting('green');
  const { appearance } = loadAppearance(accessor);

  expect(appearance.lookChoice()).toBe('green'); // before any await
  await flush(); // the asynchronous read agrees; nothing changes

  const seen: string[] = [];
  const unsubscribe = appearance.subscribeLook(next => seen.push(next));
  expect(seen).toEqual(['green']); // one value, never a blue-then-green pair
  unsubscribe();
});

test('without the constant, the stored colour theme arrives by the asynchronous read and is announced', async () => {
  const accessor = accessorWith(Promise.resolve('green'));
  const { appearance } = loadAppearance(accessor);

  expect(appearance.lookChoice()).toBe('blue'); // the default, until the read lands

  const seen: string[] = [];
  const unsubscribe = appearance.subscribeLook(next => seen.push(next));
  await flush();

  expect(appearance.lookChoice()).toBe('green');
  expect(seen).toEqual(['blue', 'green']);
  expect(accessor.getLook).toHaveBeenCalledTimes(1);
  unsubscribe();
});

test('without the constant, a read landing before anyone subscribes is replayed', async () => {
  // App takes the value first and subscribes from an effect: a read that
  // lands in between is heard on subscribing.
  const accessor = accessorWith(Promise.resolve('green'));
  const { appearance } = loadAppearance(accessor);
  await flush();

  const seen: string[] = [];
  const unsubscribe = appearance.subscribeLook(next => seen.push(next));
  expect(seen).toEqual(['green']);
  unsubscribe();
});

test('an absent or unrecognised constant leaves the asynchronous read to answer', async () => {
  for (const constant of ['', 'dark', 'Green']) {
    const accessor: AccessorMock = {
      ...accessorWith(Promise.resolve('green')),
      initialLook: constant,
    };
    const { appearance } = loadAppearance(accessor);
    expect(appearance.lookChoice()).toBe('blue');
    await flush();
    expect(appearance.lookChoice()).toBe('green');
  }
});

test('a choice made this session beats the constant it disagrees with', async () => {
  const accessor = accessorBooting('green');
  const { appearance } = loadAppearance(accessor);
  expect(appearance.lookChoice()).toBe('green');

  appearance.setLookChoice('blue');
  await flush(); // the asynchronous read still answers green behind it

  expect(appearance.lookChoice()).toBe('blue');
  expect(accessor.setLook!).toHaveBeenCalledWith('blue');
});

test('a choice made this session beats a read that arrives late', async () => {
  let resolveStored!: (value: string) => void;
  const accessor = accessorWith(
    new Promise<string>(resolve => {
      resolveStored = resolve;
    }),
  );
  const { appearance } = loadAppearance(accessor);
  const seen: string[] = [];
  const unsubscribe = appearance.subscribeLook(next => seen.push(next));

  appearance.setLookChoice('green');
  resolveStored('blue'); // yesterday's stored value lands after the choice
  await flush();

  expect(appearance.lookChoice()).toBe('green');
  expect(seen).toEqual(['blue', 'green']);
  expect(accessor.setLook!).toHaveBeenCalledWith('green');
  unsubscribe();
});

test('persistence goes through the accessor, never RN Settings, and never the appearance key', async () => {
  const accessor = accessorBooting('');
  const { appearance, settingsSet } = loadAppearance(accessor);
  await flush();

  appearance.setLookChoice('green');

  expect(accessor.setLook!).toHaveBeenCalledWith('green');
  expect(accessor.setAppearance).not.toHaveBeenCalled();
  expect(settingsSet).not.toHaveBeenCalled();
  expect(appearance.lookChoice()).toBe('green');
});

test('every pick is stored, the colour already on screen included', async () => {
  const accessor = accessorBooting('');
  const { appearance } = loadAppearance(accessor);
  await flush();

  appearance.setLookChoice('blue');

  expect(accessor.setLook!).toHaveBeenCalledWith('blue');
  expect(appearance.lookChoice()).toBe('blue');
});

test('an unrecognised or absent stored value leaves blue standing', async () => {
  for (const stored of ['', 'dark', 'Green']) {
    const { appearance } = loadAppearance(accessorWith(Promise.resolve(stored)));
    await flush();
    expect(appearance.lookChoice()).toBe('blue');
  }
});

test('with nothing stored the app is blue, from the first frame on', async () => {
  const { appearance } = loadAppearance(accessorBooting(''));
  expect(appearance.lookChoice()).toBe('blue');
  await flush();
  expect(appearance.lookChoice()).toBe('blue');
});

test('a failed read leaves blue standing', async () => {
  const accessor = accessorBooting('');
  accessor.getLook = jest.fn(() => Promise.reject(new Error('read failed')));
  const { appearance } = loadAppearance(accessor);
  await flush();
  expect(accessor.getLook).toHaveBeenCalledTimes(1);
  expect(appearance.lookChoice()).toBe('blue');
});

test('a failed write keeps the choice for this session', async () => {
  const accessor = accessorBooting('');
  accessor.setLook = jest.fn(async () => {
    throw new Error('write failed');
  });
  const { appearance } = loadAppearance(accessor);
  appearance.setLookChoice('green');
  await flush();
  expect(appearance.lookChoice()).toBe('green');
});

test('the colour theme tells the system nothing', async () => {
  // The light or dark override stays the appearance choice's alone.
  const native = {
    setColorScheme: jest.fn(),
    getColorScheme: jest.fn(() => 'light'),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };
  const accessor = { ...accessorBooting('green'), initialAppearance: 'dark' };
  const { appearance } = loadAppearance(accessor, native);
  await flush();
  appearance.setLookChoice('blue');
  appearance.setLookChoice('green');
  expect(native.setColorScheme.mock.calls).toEqual([['dark']]);
});

test('a missing accessor degrades to in-memory, never a crash', async () => {
  const { appearance, settingsSet } = loadAppearance(null);
  await flush();

  expect(appearance.lookChoice()).toBe('blue');
  appearance.setLookChoice('green');
  expect(appearance.lookChoice()).toBe('green');
  expect(settingsSet).not.toHaveBeenCalled();
});

test('an accessor that answers only the appearance leaves the colour theme blue and the appearance working', async () => {
  const accessor: AccessorMock = {
    getAppearance: jest.fn(async () => 'dark'),
    setAppearance: jest.fn(async () => undefined),
  };
  const { appearance } = loadAppearance(accessor);
  await flush();

  expect(appearance.lookChoice()).toBe('blue');
  expect(appearance.appearanceChoice()).toBe('dark');
  appearance.setLookChoice('green');
  expect(appearance.lookChoice()).toBe('green');
});

describe('a preference of the device, not of a workspace', () => {
  test('the stored colour theme is read before unlock and is the same in the real and in the duress session', async () => {
    const accessor = accessorBooting('green');
    const { appearance } = loadAppearance(accessor);
    // Before unlock: no database is opened to read it.
    const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
      open: jest.Mock;
    };
    expect(appearance.lookChoice()).toBe('green');
    expect(sqlite.open).not.toHaveBeenCalled();

    const { session } = require('../src/session') as typeof import('../src/session');
    const db = require('../src/db') as typeof import('../src/db');
    session.setMode('real');
    db.setWorkspace('real');
    expect(appearance.lookChoice()).toBe('green');
    session.setMode('duress');
    db.setWorkspace('decoy');
    await flush();
    expect(appearance.lookChoice()).toBe('green');

    // Chosen in the duress session, it is stored for the device.
    appearance.setLookChoice('blue');
    expect(accessor.setLook!).toHaveBeenCalledWith('blue');
    session.setMode('real');
    db.setWorkspace('real');
    expect(appearance.lookChoice()).toBe('blue');
  });

  test('choosing it reaches only the accessor: no request, no database', async () => {
    const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
    const requests: unknown[] = [];
    globalThis.fetch = jest.fn((...args: unknown[]) => {
      requests.push(args);
      // Never answers: a request is recorded, never served.
      return new Promise(() => undefined);
    }) as unknown as typeof fetch;
    globalThis.WebSocket = jest.fn((...args: unknown[]) => {
      requests.push(args);
    }) as unknown as typeof WebSocket;
    try {
      const accessor = accessorBooting('');
      const { appearance } = loadAppearance(accessor);
      const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
        open: jest.Mock;
      };
      const { session } = require('../src/session') as typeof import('../src/session');
      for (const mode of ['real', 'duress'] as const) {
        session.setMode(mode);
        appearance.setLookChoice('green');
        appearance.setLookChoice('blue');
      }
      await flush();
      expect(requests).toEqual([]);
      expect(sqlite.open).not.toHaveBeenCalled();
      expect(accessor.setLook!.mock.calls).toEqual([['green'], ['blue'], ['green'], ['blue']]);
    } finally {
      globalThis.fetch = real.fetch;
      globalThis.WebSocket = real.WebSocket;
    }
  });
});
