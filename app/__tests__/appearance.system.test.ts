/**
 * On iOS the appearance choice lives in NSUserDefaults under one key,
 * `tacendum.appearance`, read through React Native's `Settings` when the
 * module loads. With nothing stored the app follows the phone. A stored
 * choice is read back exactly as it was stored, so a person who chose light,
 * dark or the phone's setting keeps that choice.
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

const KEY = 'tacendum.appearance';

interface SettingsMock {
  get: jest.Mock;
  set: jest.Mock;
  store: Map<string, unknown>;
}

/**
 * React Native's native Appearance module as the phone presents it: the
 * colour scheme it reports is the override the app set, or the phone's own
 * setting when there is none ('unspecified'). Jest has no native module, so
 * without this stand-in `Appearance.setColorScheme` does nothing at all.
 */
interface NativeAppearanceFake {
  phone: 'light' | 'dark';
  override: string;
  setColorScheme: jest.Mock;
  getColorScheme: jest.Mock;
  addListener: jest.Mock;
  removeListeners: jest.Mock;
}

function nativeAppearance(phone: 'light' | 'dark'): NativeAppearanceFake {
  const fake: NativeAppearanceFake = {
    phone,
    override: 'unspecified',
    setColorScheme: jest.fn((scheme: string) => {
      fake.override = scheme;
    }),
    getColorScheme: jest.fn(() =>
      fake.override === 'unspecified' ? fake.phone : fake.override,
    ),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };
  return fake;
}

/** A fresh module over a fresh store that holds `stored` (or nothing), and,
 * when given, a native Appearance module standing in for the phone's. */
function launchWith(
  stored?: unknown,
  native?: NativeAppearanceFake,
): {
  appearance: AppearanceModule;
  settings: SettingsMock;
} {
  jest.resetModules();
  const settings = (
    jest.requireMock('react-native/Libraries/Settings/Settings') as {
      default: SettingsMock;
    }
  ).default;
  if (stored !== undefined) {
    settings.store.set(KEY, stored);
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

/** What `useColorScheme` answers: the hook reads exactly this. */
function hookAnswer(): string | null | undefined {
  const { Appearance } = require('react-native') as typeof import('react-native');
  return Appearance.getColorScheme();
}

test('the platform under test is iOS', () => {
  const { Platform } = require('react-native') as typeof import('react-native');
  expect(Platform.OS).toBe('ios');
});

test('with nothing stored the app follows the phone', () => {
  const { appearance, settings } = launchWith();
  expect(settings.get).toHaveBeenCalledWith(KEY);
  expect(appearance.appearanceChoice()).toBe('system');
});

test('a stored light, dark or system is read back as that choice', () => {
  for (const stored of ['light', 'dark', 'system'] as const) {
    const { appearance } = launchWith(stored);
    expect(appearance.appearanceChoice()).toBe(stored);
  }
});

test('a stored value that is not one of the three follows the phone', () => {
  for (const stored of ['', 'blue', 'Dark', 1, null]) {
    const { appearance } = launchWith(stored);
    expect(appearance.appearanceChoice()).toBe('system');
  }
});

test('choosing light with nothing stored stores light, and the next launch reads it', () => {
  const first = launchWith();
  first.appearance.setAppearanceChoice('light');
  expect(first.settings.set).toHaveBeenCalledWith({ [KEY]: 'light' });
  expect(first.settings.store.get(KEY)).toBe('light');

  const next = launchWith('light');
  expect(next.appearance.appearanceChoice()).toBe('light');
});

test('each choice made over another stored choice stores itself', () => {
  const cases = [
    ['dark', 'light'],
    ['light', 'system'],
    ['system', 'dark'],
  ] as const;
  for (const [stored, chosen] of cases) {
    const { appearance, settings } = launchWith(stored);
    appearance.setAppearanceChoice(chosen);
    expect(settings.store.get(KEY)).toBe(chosen);
    expect(appearance.appearanceChoice()).toBe(chosen);
  }
});

test('reading the choice writes nothing', () => {
  for (const stored of [undefined, 'light', 'dark', 'system', 'blue']) {
    const { settings } = launchWith(stored);
    expect(settings.set).not.toHaveBeenCalled();
  }
});

describe('the system is told which appearance the app shows', () => {
  // [what is stored, what the system is handed]
  const told = [
    [undefined, 'unspecified'],
    ['light', 'light'],
    ['dark', 'dark'],
    ['system', 'unspecified'],
  ] as const;

  for (const phone of ['light', 'dark'] as const) {
    for (const [stored, handed] of told) {
      const choice = stored ?? 'system';
      const shows = choice === 'system' ? phone : choice;
      test(`stored ${stored ?? 'nothing'}, phone ${phone}: the system is handed ${handed}, the hook answers ${shows} and the theme is ${shows}`, () => {
        const native = nativeAppearance(phone);
        const { appearance } = launchWith(stored, native);

        // Handed over when the module loads, ahead of the first render.
        expect(native.setColorScheme).toHaveBeenCalledTimes(1);
        expect(native.setColorScheme).toHaveBeenCalledWith(handed);
        expect(hookAnswer()).toBe(shows);
        expect(
          appearance.resolveAppearance(appearance.appearanceChoice(), hookAnswer()),
        ).toBe(shows);
      });
    }
  }

  test('each choice made in the session is handed over at once, and system lets the phone answer again', () => {
    const native = nativeAppearance('dark');
    const { appearance } = launchWith('light', native);
    expect(hookAnswer()).toBe('light');

    appearance.setAppearanceChoice('system');
    expect(native.setColorScheme).toHaveBeenLastCalledWith('unspecified');
    expect(hookAnswer()).toBe('dark');
    expect(appearance.resolveAppearance('system', hookAnswer())).toBe('dark');

    native.phone = 'light'; // the phone switches while the app follows it
    expect(native.getColorScheme()).toBe('light');

    appearance.setAppearanceChoice('dark');
    expect(native.setColorScheme).toHaveBeenLastCalledWith('dark');
    expect(hookAnswer()).toBe('dark');

    appearance.setAppearanceChoice('light');
    expect(native.setColorScheme).toHaveBeenLastCalledWith('light');
    expect(hookAnswer()).toBe('light');
    expect(native.setColorScheme.mock.calls.map(call => call[0])).toEqual([
      'light',
      'unspecified',
      'dark',
      'light',
    ]);
  });

  test('becoming active hands the current choice over again, for a window that appeared since', () => {
    const native = nativeAppearance('dark');
    const { appearance } = launchWith('light', native);
    const { AppState } = require('react-native') as {
      AppState: { addEventListener: jest.Mock };
    };
    const onChange = AppState.addEventListener.mock.calls.find(
      call => call[0] === 'change',
    )?.[1] as ((state: string) => void) | undefined;
    expect(onChange).toBeDefined();

    onChange!('background');
    onChange!('inactive');
    expect(native.setColorScheme).toHaveBeenCalledTimes(1);

    onChange!('active');
    expect(native.setColorScheme).toHaveBeenCalledTimes(2);
    expect(native.setColorScheme).toHaveBeenLastCalledWith('light');

    appearance.setAppearanceChoice('system');
    onChange!('active');
    expect(native.setColorScheme).toHaveBeenLastCalledWith('unspecified');
  });

  test('without a native module nothing is handed over and nothing breaks', () => {
    const { appearance } = launchWith('dark');
    expect(appearance.appearanceChoice()).toBe('dark');
    appearance.setAppearanceChoice('light');
    expect(appearance.appearanceChoice()).toBe('light');
  });

  test('the theme resolves light and dark as chosen, and system as the phone says', () => {
    const { appearance } = launchWith();
    for (const phone of ['light', 'dark', null, undefined, 'unspecified']) {
      expect(appearance.resolveAppearance('light', phone)).toBe('light');
      expect(appearance.resolveAppearance('dark', phone)).toBe('dark');
    }
    expect(appearance.resolveAppearance('system', 'dark')).toBe('dark');
    expect(appearance.resolveAppearance('system', 'light')).toBe('light');
    // A phone that cannot say draws the light palette.
    expect(appearance.resolveAppearance('system', null)).toBe('light');
    expect(appearance.resolveAppearance('system', 'unspecified')).toBe('light');
  });
});
