import { useState } from 'react';
import { View } from 'react-native';
import { formatKitchenTime, type KitchenProvider, type MealBatch } from '../data/kitchens';
import { formatNumber } from '../lib/format';
import { kitchenPrice } from './price';
import { Action, KitchenText, useKitchenStyles } from './Controls';
import { RequestForm } from './RequestForm';
import { useKitchenCopy } from './copy';

interface Props {
  service: 'meals' | 'chef';
  providers: KitchenProvider[];
  batches: MealBatch[];
  requestKey: (signature: string) => string;
  onSent: (signature: string) => void;
  refresh: () => void;
}

export function Catalog({ service, providers, batches, requestKey, onSent, refresh }: Props) {
  const { locale, label } = useKitchenCopy();
  const s = useKitchenStyles();
  const [selected, setSelected] = useState<string | null>(null);
  const common = { requestKey, onSent, refresh, onClose: () => setSelected(null) };
  if (service === 'chef') {
    const chefs = providers.filter(p => p.offers_chef && p.status === 'approved');
    if (!chefs.length) return <KitchenText>{label('emptyChef')}</KitchenText>;
    return <>{chefs.map(chef => <View key={chef.id} style={s.card}>
      <KitchenText kind="heading">{chef.name}</KitchenText>
      <KitchenText kind="muted">{chef.area}</KitchenText>
      {!!chef.bio && <KitchenText>{chef.bio}</KitchenText>}
      {selected === chef.id ? <RequestForm {...common} provider={chef} />
        : <Action icon="chef" label={label('chefAction')} onPress={() => setSelected(chef.id)} />}
    </View>)}</>;
  }

  const cooks = new Map(providers.filter(p => p.offers_meals && p.status === 'approved').map(p => [p.id, p]));
  const active = batches.flatMap(batch => {
    const cook = cooks.get(batch.provider_id);
    return cook && batch.portions_left > 0 && Date.parse(batch.cutoff_at) > Date.now() ? [{ batch, cook }] : [];
  });
  if (!active.length) return <KitchenText>{label('emptyMeals')}</KitchenText>;
  return <>{active.map(({ batch, cook }) => <View key={batch.id} style={s.card}>
    <KitchenText kind="heading">{batch.title}</KitchenText>
    <KitchenText>{cook.name} · {cook.area}</KitchenText>
    {!!batch.description && <KitchenText>{batch.description}</KitchenText>}
    <KitchenText kind="muted">{batch.allergens ? label('allergens') + ' · ' + batch.allergens : label('missingAllergens')}</KitchenText>
    <KitchenText>{kitchenPrice(batch.price_egp, locale)} · {label('price')}</KitchenText>
    <KitchenText>{label('available')} · {formatNumber(batch.portions_left, locale)}</KitchenText>
    <KitchenText>{label('cutoff')} · {formatKitchenTime(batch.cutoff_at, locale)}</KitchenText>
    <KitchenText>{label('ready')} · {formatKitchenTime(batch.ready_at, locale)}</KitchenText>
    {selected === batch.id ? <RequestForm {...common} provider={cook} batch={batch} />
      : <Action icon="mealReady" label={label('mealAction')} onPress={() => setSelected(batch.id)} />}
  </View>)}</>;
}
