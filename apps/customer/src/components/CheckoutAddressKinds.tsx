import { Pressable, View } from 'react-native';
import { useT } from '../i18n';
import { makeStyles } from '../themeProvider';
import type { AddressKind } from '../data/types';
import { font, radius } from '../theme';
import { addressKinds } from '../lib/checkoutDetails';
import { useDirection } from '../lib/direction';
import { selection } from '../haptics';
import { IconLabel } from './IconLabel';

export function CheckoutAddressKinds({ active, onChange, disabled }: {
  active?: AddressKind;
  onChange: (kind: AddressKind) => void;
  disabled?: boolean;
}) {
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  return (
    <View style={[styles.tabs, dir.row]}>
      {addressKinds.map(kind => {
        const selected = active === kind;
        const label = t(kind === 'hotel' ? 'address.hotel' : kind === 'street' ? 'address.street' : 'address.beach');
        return (
          <Pressable key={kind} disabled={disabled} testID={`address-kind-${kind}`}
            onPress={() => { selection(); onChange(kind); }}
            accessibilityRole={active ? 'tab' : 'button'} accessibilityLabel={label}
            accessibilityState={{ selected, disabled }} style={[styles.tab, selected && styles.selected]}>
            <IconLabel icon={kind === 'hotel' ? 'hotel' : kind === 'street' ? 'location' : 'beach'}
              style={[styles.text, selected && styles.activeText]}>{label}</IconLabel>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  tabs: { gap: 6, flexWrap: 'wrap' },
  tab: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.bgSoft,
    justifyContent: 'center', alignItems: 'center', minHeight: 44, flexGrow: 1 },
  selected: { backgroundColor: colors.ink },
  text: { fontSize: font.sizes.md, color: colors.ink, fontWeight: font.weights.bold },
  activeText: { color: colors.onInk },
}));
