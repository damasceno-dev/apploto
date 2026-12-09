import { Stack } from 'expo-router';
import { useTheme } from '@/theme/provider';
import { useLeaving } from './leave';

/**
 * The app's native stack. Its back swipe (iOS) leaves without asking: it is off while something typed
 * is only on a screen (see `LeaveProvider`).
 */
export function NavigationStack() {
  const { reducedMotion } = useTheme();
  const { blocking } = useLeaving();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        gestureEnabled: !blocking,
        fullScreenGestureEnabled: true,
        animation: reducedMotion ? 'none' : 'default',
      }}
    />
  );
}
