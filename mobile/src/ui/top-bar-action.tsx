import { forwardRef, type ReactNode } from 'react';
import { View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { radius, spacing } from '@/theme/style';
import { FocusRing, PressableBox, useFocusState } from './focus';

export const TopBarAction = forwardRef<
  View,
  {
    label: string;
    testID: string;
    disabled?: boolean;
    onPress: () => void;
    children: ReactNode;
  }
>(function TopBarAction({ label, testID, disabled, onPress, children }, ref) {
  const { colors } = useTheme();
  const [focused, handlers] = useFocusState();
  return (
    <PressableBox
      ref={ref}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      {...handlers}
      style={(pressed) => ({
        alignItems: 'center',
        justifyContent: 'center',
        flexDirection: 'row',
        gap: spacing.inline.xs,
        minHeight: spacing.size['touch-target-min'],
        minWidth: spacing.size['touch-target-min'],
        paddingHorizontal: spacing.inline.xs,
        borderRadius: radius.control,
        backgroundColor: pressed ? colors.sem.surface.hover : undefined,
      })}
    >
      {children}
      <FocusRing visible={focused} />
    </PressableBox>
  );
});
