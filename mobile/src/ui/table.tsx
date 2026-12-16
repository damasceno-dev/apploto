import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { spacing } from '@/theme/style';
import { AppText } from './text';

/** One ruled row with a separate trailing control. At large text the control moves below the name. */
export function GroupedRow({
  title,
  details,
  action,
  children,
  testID,
}: {
  readonly title: string;
  readonly details?: ReactNode;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
  readonly testID?: string;
}) {
  const { colors, width, fontScale } = useTheme();
  const stacked = width / Math.max(1, fontScale) < spacing.size['dialog-max'] / 2;
  return (
    <View
      testID={testID}
      style={{
        gap: spacing.stack.xs,
        borderTopWidth: spacing.size['border-width'],
        borderTopColor: colors.sem.border.subtle,
        paddingVertical: spacing.stack.xs,
      }}
    >
      <View
        style={{
          flexDirection: stacked ? 'column' : 'row',
          alignItems: stacked ? 'stretch' : 'center',
          gap: spacing.inline.sm,
        }}
      >
        <View style={{ flex: stacked ? undefined : 1, minWidth: 0, gap: spacing.stack.xs }}>
          <AppText variant="body-strong">{title}</AppText>
          {details}
        </View>
        {action ? (
          <View
            style={{
              alignSelf: stacked ? 'flex-end' : undefined,
              maxWidth: stacked ? '100%' : '48%',
            }}
          >
            {action}
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/** A row's further actions after its trailing one: a quiet wrapping line under its figures. */
export function RowActions({ children }: { readonly children: ReactNode }) {
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: spacing.inline.lg,
        rowGap: spacing.stack.xs,
      }}
    >
      {children}
    </View>
  );
}
