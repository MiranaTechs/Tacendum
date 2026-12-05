/**
 * A process started with no window still starts the app's call handling.
 *
 * On iOS a call can start the app with no scene, and so with no window: a
 * VoIP push launches the process in the background, React Native starts in
 * the app delegate, and nothing lays the root view out. SafeAreaProvider
 * without initial metrics renders nothing until its native view reports
 * insets, and that view reports nothing until it is laid out in a window. If
 * the root provider waited, AppContent would never mount and its mount effect
 * (startCalling: the PushKit registration, the CallKit events raised before
 * JavaScript existed) would never run for the call that woke the app.
 *
 * This suite runs the library's real SafeAreaProvider JavaScript (the global
 * jest mock, which reports insets at once, is turned off here) over a native
 * provider that never reports insets, which is what a windowless process has.
 */
jest.unmock('react-native-safe-area-context');
jest.mock('../src/call', () => ({
  ...jest.requireActual('../src/call'),
  startCalling: jest.fn(() => Promise.resolve(() => undefined)),
}));

import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import {
  SafeAreaProvider,
  initialWindowMetrics,
} from 'react-native-safe-area-context';
import App from '../App';
import { startCalling } from '../src/call';

const mockedStartCalling = startCalling as jest.MockedFunction<
  typeof startCalling
>;

beforeEach(() => mockedStartCalling.mockClear());

test('the environment has no window: the library has no initial metrics', () => {
  expect(initialWindowMetrics).toBeNull();
});

test('without initial metrics the provider renders nothing while no window reports insets', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider>
        <Text testID="probe">content</Text>
      </SafeAreaProvider>,
    );
  });
  expect(tree.root.findAll(n => n.props?.testID === 'probe')).toHaveLength(0);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('on iOS the app content mounts with no window, and call handling starts', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
    await Promise.resolve();
  });
  expect(mockedStartCalling).toHaveBeenCalledTimes(1);
  await ReactTestRenderer.act(async () => tree.unmount());
});

describe('rootSafeAreaMetrics', () => {
  test('on iOS with no window: zero insets and the window frame the library falls back to', () => {
    const { rootSafeAreaMetrics } = require('../src/rootSafeArea') as typeof import('../src/rootSafeArea');
    const { Dimensions } = require('react-native') as typeof import('react-native');
    const { width, height } = Dimensions.get('window');
    expect(rootSafeAreaMetrics()).toEqual({
      insets: { top: 0, right: 0, bottom: 0, left: 0 },
      frame: { x: 0, y: 0, width, height },
    });
  });

  test('on Android: none, so the provider waits for the native insets as before', () => {
    jest.isolateModules(() => {
      jest.doMock('react-native/Libraries/Utilities/Platform', () => ({
        __esModule: true,
        default: {
          OS: 'android',
          select: (spec: Record<string, unknown>) =>
            'android' in spec ? spec.android : spec.default,
          Version: 35,
          isTesting: true,
        },
      }));
      const { rootSafeAreaMetrics } = require('../src/rootSafeArea') as typeof import('../src/rootSafeArea');
      expect(rootSafeAreaMetrics()).toBeUndefined();
    });
  });
});
