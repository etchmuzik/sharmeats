import { useDirection } from '../lib/direction';
import { Icon } from '../components/Icon';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { PrimaryButton } from '../components/PrimaryButton';
import { kitchens, type KitchenProvider } from '../data/kitchens';
import { useThemeColors } from '../themeProvider';
import { KitchenText, Field, useKitchenStyles } from './Controls';
import { useProviderLanguage } from './providerControls';

export type ProviderAction = (operation: () => Promise<unknown>, onSuccess?: () => void) => Promise<void>;
type Props = { existing: KitchenProvider | null; busy: boolean; perform: ProviderAction };

export function ProviderApplicationForm({ existing, busy, perform }: Props) {
  const { word } = useProviderLanguage();
  const styles = useKitchenStyles();
  const dir = useDirection();
  const colors = useThemeColors();
  const [name, setName] = useState(existing?.name ?? '');
  const [area, setArea] = useState(existing?.area ?? '');
  const [bio, setBio] = useState(existing?.bio ?? '');
  const [meals, setMeals] = useState(existing?.offers_meals ?? false);
  const [chef, setChef] = useState(existing?.offers_chef ?? false);
  const options = [{ label: word('home'), value: meals, change: setMeals }, { label: word('chef'), value: chef, change: setChef }];
  return <View style={styles.stack}>
    <KitchenText kind="heading">{word('apply')}</KitchenText>
    <Field label={word('name')} maxLength={120} value={name} onChangeText={setName} />
    <Field label={word('area')} maxLength={180} value={area} onChangeText={setArea} />
    <Field label={word('bio')} maxLength={2000} value={bio} onChangeText={setBio} multiline />
    <KitchenText>{word('services')}</KitchenText>
    {options.map(option => <Pressable key={option.label} accessibilityRole="checkbox" accessibilityState={{ checked: option.value }}
      accessibilityLabel={option.label} onPress={() => option.change(!option.value)} style={[dir.row, { minHeight: 44, gap: 8, alignItems: 'center', padding: 12, borderWidth: 1,
        borderRadius: 10, backgroundColor: option.value ? colors.surface : colors.bg, borderColor: option.value ? colors.ink : colors.line }]}>
      <Icon name="checkbox" active={option.value} size={21} color={colors.ink} />
      <KitchenText>{option.label}</KitchenText>
    </Pressable>)}
    <PrimaryButton icon="send" label={word('apply')} disabled={busy || !name.trim() || !area.trim() || (!meals && !chef)}
      onPress={() => perform(() => kitchens.apply({ name: name.trim(), area: area.trim(), bio: bio.trim(), offers_meals: meals, offers_chef: chef }))} />
  </View>;
}
