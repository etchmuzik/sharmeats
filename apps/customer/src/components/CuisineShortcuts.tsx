import { ScrollView, Text, View } from 'react-native';
import type { Cuisine } from '../data/types';
import { useDirection } from '../lib/direction';
import { useT } from '../i18n';
import { makeStyles } from '../themeProvider';
import type { CuisineChoice } from './CuisineArtwork';
import { homeChips } from '../lib/discovery';
import { CuisineChip } from './CuisineChip';

type Props = { period?: string; value: Cuisine | 'all'; onSelect: (key: CuisineChoice) => void };

export function CuisineShortcuts({ value, onSelect, period }: Props) {
  const dir = useDirection();
  const t = useT();
  const styles = useStyles();
  return (
    <View style={styles.wrap}>
      <Text accessibilityRole="header" style={[styles.title, dir.text]}>{t('coast.craving')}</Text>
      <ScrollView
        key={dir.isRtl ? 'rtl' : 'ltr'}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }}
        contentContainerStyle={styles.list}>
        {homeChips(period).map(choice => (
          <CuisineChip
            key={choice}
            cuisine={choice}
            label={t('cuisine.' + choice)}
            active={value === choice}
            onPress={() => onSelect(choice)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  wrap: { marginTop: 6 },
  title: { marginHorizontal: 18, fontSize: 20, fontWeight: '700', color: colors.ink },
  list: { gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
}));
