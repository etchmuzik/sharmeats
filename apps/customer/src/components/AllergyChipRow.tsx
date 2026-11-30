import { Text, View } from 'react-native';
import { font, radius } from '../theme';
import { Icon } from './Icon';
import { useDirection } from '../lib/direction';
import { makeStyles, useThemeColors } from '../themeProvider';
import { useT } from '../i18n';
import { PressableScale } from './PressableScale';
import { ALLERGY_KEYS, type AllergyKey } from '../data/types';

interface Props {
  selected: AllergyKey[];
  onChange: (next: AllergyKey[]) => void;
  conflictWith?: AllergyKey[];
}

const ALL: readonly AllergyKey[] = ALLERGY_KEYS;

export function AllergyChipRow({ selected, onChange, conflictWith }: Props) {
  const styles = useStyles();
  const colors = useThemeColors();
  const dir = useDirection();
  const t = useT();
  const conflicts = new Set(conflictWith ?? []);
  const sel = new Set(selected);

  const toggle = (k: AllergyKey) => {
    const next = new Set(sel);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    onChange(Array.from(next));
  };

  return (
    <View style={[styles.wrap, dir.row]}>
      {ALL.map((k) => {
        const isSel = sel.has(k);
        const isConflict = conflicts.has(k) && isSel;
        return (
          <PressableScale
            key={k}
            haptic="selection"
            onPress={() => toggle(k)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: isSel }}
            accessibilityLabel={t(`allergy.${k}`)}
            accessibilityHint={isConflict ? t('allergy.conflictHint') : undefined}
            style={[
              styles.chip, dir.row,
              isSel && styles.chipSel,
              isConflict && styles.chipConflict,
            ]}>
            {isSel && <Icon name={isConflict ? 'warning' : 'check'} size={16} color={isConflict ? colors.red : colors.onInk} />}
            <Text
              style={[
                styles.label,
                isSel && styles.labelSel,
                isConflict && styles.labelConflict,
              ]}>
              {t(`allergy.${k}`)}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.bgSoft,
    borderWidth: 1,
    borderColor: colors.line,
  },
  chipSel: {
    backgroundColor: colors.ink,
    borderColor: colors.ink,
  },
  chipConflict: {
    backgroundColor: colors.redSoft,
    borderColor: colors.red,
  },
  label: {
    fontSize: font.sizes.lg,
    color: colors.ink,
    fontWeight: font.weights.bold,
  },
  labelSel: { color: colors.onInk },
  labelConflict: { color: colors.red },
}));
