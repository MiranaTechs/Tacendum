import { Dimensions, Platform } from 'react-native';
import {
  initialWindowMetrics,
  type Metrics,
} from 'react-native-safe-area-context';

/**
 * The initial metrics of the app's root SafeAreaProvider.
 *
 * On iOS a process started by a call may have no window: a VoIP push can
 * launch the app in the background with no scene connected, so nothing lays
 * the root view out. SafeAreaProvider without initial metrics renders its
 * children only once its native view reports insets, which it does only when
 * laid out in a window; the app's content, and the call handling it starts
 * when it mounts, would then never run for the call that woke the process.
 *
 * So on iOS the provider always starts with metrics: the window's own when
 * the library read one at start-up, otherwise zero insets and the frame the
 * library itself falls back to. The content mounts at once, and the native
 * provider reports the real insets as soon as a window lays it out.
 *
 * Android keeps waiting for the native insets, as it always has: its process
 * starts with the activity that shows it.
 */
export function rootSafeAreaMetrics(): Metrics | undefined {
  if (Platform.OS !== 'ios') return undefined;
  if (initialWindowMetrics) return initialWindowMetrics;
  const { width, height } = Dimensions.get('window');
  return {
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    frame: { x: 0, y: 0, width, height },
  };
}
