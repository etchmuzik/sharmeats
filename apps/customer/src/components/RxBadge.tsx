/** Prescription products remain visible for reference but cannot be ordered. */
import { Text, View } from 'react-native';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { Icon } from './Icon';
import { useT } from '../i18n';

export function RxBadge({ compact = false }: { compact?: boolean }) {
  const colors = useThemeColors();
  const styles = useStyles();
  const t = useT();
  return (
    <View
      style={[styles.badge, compact && styles.compact]}
      // One label for the whole badge: a screen reader should announce
      // "Prescription required", not "icon, Prescription required".
      accessible
      accessibilityRole="text"
      accessibilityLabel={t('item.rxRequired')}>
      <Icon name="warning" size={compact ? 11 : 13} color={colors.red} />
      <Text style={[styles.text, compact && styles.textCompact]} numberOfLines={1}>
        {t('item.rxRequired')}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    backgroundColor: colors.redSoft,
    borderWidth: 1,
    borderColor: colors.red,
  },
  compact: { paddingHorizontal: 6, paddingVertical: 2, gap: 3 },
  text: { fontSize: font.sizes.sm, fontWeight: font.weights.bold, color: colors.red },
  textCompact: { fontSize: font.sizes.xs },
}));
