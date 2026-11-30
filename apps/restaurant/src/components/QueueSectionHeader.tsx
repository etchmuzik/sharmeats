/**
 * Section divider in the kitchen queue ("New", "In kitchen", "Ready").
 * The "New" section is accented so the eye lands there first on a busy tablet.
 */
import { EditorialTitle } from './CoastalType';
import { Text, View } from 'react-native';
import { font, radius, spacing } from '../theme';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';

type Props = {
  title: string;
  count: number;
  accent?: boolean;
};

export function QueueSectionHeader({ title, count, accent }: Props) {
  const colors = useThemeColors();
  const { direction } = useLocale();
  return (
    <View
      style={{
        width: '100%',
        maxWidth: 840,
        alignSelf: 'center',
        paddingTop: spacing.lg,
        paddingBottom: spacing.sm,
        backgroundColor: colors.bg,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        direction,
      }}
    >
      {/* TalkBack's "navigate by heading" gesture is the only fast way through
          a long queue; without the role a kitchen worker must swipe past every
          ticket to reach the next section. */}
      <EditorialTitle
        accessibilityRole="header"
        style={{
          fontSize: 23,
          fontWeight: '700',
          color: accent ? colors.accentText : colors.ink2,
          writingDirection: direction,
        }}
      >
        {title}
      </EditorialTitle>
      <View
        style={{
          minWidth: 22,
          alignItems: 'center',
          borderRadius: radius.pill,
          backgroundColor: accent ? colors.accentSoft : colors.sand,
          paddingHorizontal: 8,
          paddingVertical: 2,
        }}
      >
        <Text
          style={{
            fontSize: font.sizes.xs,
            fontWeight: '700',
            color: accent ? colors.accentDark : colors.ink2,
            fontVariant: ['tabular-nums'],
          }}
        >
          {count}
        </Text>
      </View>
      <View style={{ flex: 1, height: 1, backgroundColor: colors.line }} />
    </View>
  );
}
