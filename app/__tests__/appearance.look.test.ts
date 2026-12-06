/**
 * The colour theme on iOS: blue or green, kept in NSUserDefaults under one
 * key, `tacendum.look`, read through React Native's `Settings` when the module
 * loads, beside the appearance choice and in the same way. With nothing
 * stored, or a stored value that is not one of the two, the app is blue, so
 * a person who never chose and a person who upgrades both see blue.
 *
 * The colour theme is a preference of the device, not of a workspace. It is
 * read before unlock, so the lock screen draws in it; it is the same in the
 * real and in the duress session, because a colour that changed with the
 * code entered would tell the two apart; and choosing it sends nothing to
 * the server and writes nothing to the workspace database.
 *
 * Each case loads a fresh copy of the module over a `Settings` that holds
 * what the case says is stored, the order a launch has: the stored value is
 * there before the bundle runs.
 */

export {};

jest.mock('react-native/Libraries/Settings/Settings', () => {
  const store = new Map<string, unknown>();
  return {
    __esModule: true,
    default: {
      get: jest.fn((key: string) => store.get(key)),
      set: jest.fn((values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) {
          store.set(key, value);
        }
      }),
      store,
    },
  };
});

type AppearanceModule = typeof import('../src/appearance');

const LOOK_KEY = 'tacendum.look';
const APPEARANCE_KEY = 'tacendum.appearance';

interface SettingsMock {
  get: jest.Mock;
  set: jest.Mock;
  store: Map<string, unknown>;
}

/** React Native's native Appearance module, which jest does not have: a
 * recorder of what the system is told. */
function nativeAppearance(): { setColorScheme: jest.Mock } & Record<string, jest.Mock> {
  return {
    setColorScheme: jest.fn(),
    getColorScheme: jest.fn(() => 'light'),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };
}

/** A fresh module over a fresh store holding `stored` (key to value), and,
 * when given, a native Appearance module standing in for the phone's. */
function launchWith(
  stored: Record<string, unknown> = {},
  native?: { setColorScheme: jest.Mock },
): { appearance: AppearanceModule; settings: SettingsMock } {
  jest.resetModules();
  const settings = (
    jest.requireMock('react-native/Libraries/Settings/Settings') as {
      default: SettingsMock;
    }
  ).default;
  for (const [key, value] of Object.entries(stored)) {
    settings.store.set(key, value);
  }
  const rn = require('react-native') as {
    NativeModules: Record<string, unknown>;
  };
  if (native) {
    rn.NativeModules.Appearance = native;
  } else {
    delete rn.NativeModules.Appearance;
  }
  return {
    appearance: require('../src/appearance') as AppearanceModule,
    settings,
  };
}

test('the platform under test is iOS', () => {
  const { Platform } = require('react-native') as typeof import('react-native');
  expect(Platform.OS).toBe('ios');
});

test('with nothing stored the colour theme is blue', () => {
  const { appearance, settings } = launchWith();
  expect(settings.get).toHaveBeenCalledWith(LOOK_KEY);
  expect(appearance.lookChoice()).toBe('blue');
});

test('a stored blue or green is read back as that colour theme', () => {
  for (const stored of ['blue', 'green'] as const) {
    const { appearance } = launchWith({ [LOOK_KEY]: stored });
    expect(appearance.lookChoice()).toBe(stored);
  }
});

test('a stored value that is not one of the two is blue', () => {
  for (const stored of ['', 'Green', 'red', 'dark', 1, null]) {
    const { appearance } = launchWith({ [LOOK_KEY]: stored });
    expect(appearance.lookChoice()).toBe('blue');
  }
});

test('choosing green with nothing stored stores green, and the next launch reads it', () => {
  const first = launchWith();
  first.appearance.setLookChoice('green');
  expect(first.settings.set).toHaveBeenCalledWith({ [LOOK_KEY]: 'green' });
  expect(first.settings.store.get(LOOK_KEY)).toBe('green');
  expect(first.appearance.lookChoice()).toBe('green');

  const next = launchWith({ [LOOK_KEY]: 'green' });
  expect(next.appearance.lookChoice()).toBe('green');
});

test('every pick is stored, the colour already on screen included', () => {
  // Blue on a phone that never chose is the default, not a choice: storing
  // the pick keeps a later default from moving a person who chose blue.
  const cases = [
    [undefined, 'blue'],
    ['green', 'blue'],
    ['blue', 'green'],
    ['green', 'green'],
  ] as const;
  for (const [stored, chosen] of cases) {
    const { appearance, settings } = launchWith(
      stored === undefined ? {} : { [LOOK_KEY]: stored },
    );
    appearance.setLookChoice(chosen);
    expect(settings.set).toHaveBeenCalledWith({ [LOOK_KEY]: chosen });
    expect(settings.store.get(LOOK_KEY)).toBe(chosen);
    expect(appearance.lookChoice()).toBe(chosen);
  }
});

test('reading the colour theme writes nothing', () => {
  for (const stored of [undefined, 'blue', 'green', 'red']) {
    const { appearance, settings } = launchWith(
      stored === undefined ? {} : { [LOOK_KEY]: stored },
    );
    appearance.lookChoice();
    expect(settings.set).not.toHaveBeenCalled();
  }
});

test('the colour theme leaves the appearance choice and the system alone', () => {
  // The light or dark override the system is handed stays the appearance
  // choice's alone: the keyboard, alerts and sheets follow the mode.
  const native = nativeAppearance();
  const { appearance, settings } = launchWith(
    { [LOOK_KEY]: 'green', [APPEARANCE_KEY]: 'dark' },
    native,
  );
  expect(native.setColorScheme.mock.calls).toEqual([['dark']]);

  appearance.setLookChoice('blue');
  appearance.setLookChoice('green');

  expect(native.setColorScheme.mock.calls).toEqual([['dark']]);
  expect(appearance.appearanceChoice()).toBe('dark');
  expect(settings.set.mock.calls).toEqual([
    [{ [LOOK_KEY]: 'blue' }],
    [{ [LOOK_KEY]: 'green' }],
  ]);
});

test('choosing an appearance leaves the colour theme as it is', () => {
  const { appearance, settings } = launchWith({ [LOOK_KEY]: 'green' });
  appearance.setAppearanceChoice('dark');
  expect(appearance.lookChoice()).toBe('green');
  expect(settings.store.get(LOOK_KEY)).toBe('green');
});

test('subscribing replays the current colour theme, then notifies each change exactly once', () => {
  const { appearance } = launchWith();
  const seen: string[] = [];
  const unsubscribe = appearance.subscribeLook(next => seen.push(next));
  appearance.setLookChoice('green');
  appearance.setLookChoice('green'); // unchanged: stored again, not announced
  appearance.setLookChoice('blue');
  unsubscribe();
  appearance.setLookChoice('green');
  expect(seen).toEqual(['blue', 'green', 'blue']);
  expect(appearance.lookChoice()).toBe('green');
});

test('an appearance subscriber hears nothing of the colour theme, and the reverse', () => {
  const { appearance } = launchWith();
  const looks: string[] = [];
  const modes: string[] = [];
  const offLook = appearance.subscribeLook(next => looks.push(next));
  const offMode = appearance.subscribeAppearance(next => modes.push(next));
  appearance.setLookChoice('green');
  appearance.setAppearanceChoice('dark');
  offLook();
  offMode();
  expect(looks).toEqual(['blue', 'green']);
  expect(modes).toEqual(['system', 'dark']);
});

describe('a preference of the device, not of a workspace', () => {
  type Recorder = { calls: unknown[][] };
  const realGlobals: Record<string, unknown> = {};
  let network: Record<'fetch' | 'WebSocket' | 'XMLHttpRequest', Recorder>;

  beforeEach(() => {
    // Every way the JavaScript side reaches the server, replaced by a
    // recorder: a request through any of them is a call here.
    network = { fetch: { calls: [] }, WebSocket: { calls: [] }, XMLHttpRequest: { calls: [] } };
    for (const name of ['fetch', 'WebSocket', 'XMLHttpRequest'] as const) {
      realGlobals[name] = (globalThis as Record<string, unknown>)[name];
      (globalThis as Record<string, unknown>)[name] = function record(...args: unknown[]) {
        network[name].calls.push(args);
      };
    }
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(realGlobals)) {
      (globalThis as Record<string, unknown>)[name] = value;
    }
  });

  /** The workspace database and the Keychain of this module registry. */
  function stores(): {
    sqlite: { open: jest.Mock; __sqlite: { opened: unknown[] } };
    crypto: Record<string, unknown> & { __keychain: Map<string, string> };
  } {
    return {
      sqlite: jest.requireMock('@op-engineering/op-sqlite'),
      crypto: jest.requireMock('tacendum-crypto'),
    };
  }

  function cryptoCalls(crypto: Record<string, unknown>): string[] {
    return Object.entries(crypto)
      .filter(([, fn]) => jest.isMockFunction(fn) && (fn as jest.Mock).mock.calls.length > 0)
      .map(([name]) => name);
  }

  test('it is read before unlock: no database is opened and nothing in the Keychain is touched', () => {
    const { appearance } = launchWith({ [LOOK_KEY]: 'green' });
    // The lock screen draws from this value before any code is entered.
    expect(appearance.lookChoice()).toBe('green');
    const { sqlite, crypto } = stores();
    expect(sqlite.open).not.toHaveBeenCalled();
    expect(sqlite.__sqlite.opened).toEqual([]);
    expect(cryptoCalls(crypto)).toEqual([]);
  });

  test('it is the same in the real and in the duress session, whichever chose it', () => {
    const { appearance, settings } = launchWith({ [LOOK_KEY]: 'green' });
    const { session } = require('../src/session') as typeof import('../src/session');
    const db = require('../src/db') as typeof import('../src/db');
    const seen: string[] = [];
    const unsubscribe = appearance.subscribeLook(next => seen.push(next));

    session.setMode('real');
    db.setWorkspace('real');
    expect(appearance.lookChoice()).toBe('green');

    session.setMode('duress');
    db.setWorkspace('decoy');
    expect(appearance.lookChoice()).toBe('green');
    // Entering either session announces nothing: there is nothing to redraw.
    expect(seen).toEqual(['green']);

    // A pick in the duress session is the device's, as a pick in the real
    // one is: it is stored, and the real session draws it too.
    appearance.setLookChoice('blue');
    expect(settings.store.get(LOOK_KEY)).toBe('blue');
    session.setMode('real');
    db.setWorkspace('real');
    expect(appearance.lookChoice()).toBe('blue');
    unsubscribe();

    // And the next launch, before any unlock, reads the same.
    const next = launchWith({ [LOOK_KEY]: settings.store.get(LOOK_KEY) });
    expect(next.appearance.lookChoice()).toBe('blue');
  });

  test('choosing it sends nothing to the server and writes nothing to the workspace database', () => {
    const { appearance, settings } = launchWith();
    const { session } = require('../src/session') as typeof import('../src/session');
    const db = require('../src/db') as typeof import('../src/db');
    const { sqlite, crypto } = stores();

    for (const [mode, workspace] of [
      ['real', 'real'],
      ['duress', 'decoy'],
    ] as const) {
      session.setMode(mode);
      db.setWorkspace(workspace);
      appearance.setLookChoice('green');
      appearance.setLookChoice('blue');
    }

    expect(network.fetch.calls).toEqual([]);
    expect(network.WebSocket.calls).toEqual([]);
    expect(network.XMLHttpRequest.calls).toEqual([]);
    expect(sqlite.open).not.toHaveBeenCalled();
    expect(sqlite.__sqlite.opened).toEqual([]);
    expect(crypto.__keychain.size).toBe(0);
    expect(cryptoCalls(crypto)).toEqual([]);
    // What it does write: the one key of the device's preferences.
    expect(new Set(settings.set.mock.calls.flatMap(call => Object.keys(call[0])))).toEqual(
      new Set([LOOK_KEY]),
    );
  });

  test('the recorders can fail: a request and a database write are seen', () => {
    // The stand-ins record what reaches them, so an empty record above means
    // nothing was sent, not that nothing was watched.
    void fetch('https://example.invalid/');
    expect(network.fetch.calls).toHaveLength(1);
    jest.resetModules();
    const { sqlite } = stores();
    sqlite.open({ name: 'example.sqlite' });
    expect(sqlite.open).toHaveBeenCalled();
    expect(sqlite.__sqlite.opened).not.toEqual([]);
  });
});
