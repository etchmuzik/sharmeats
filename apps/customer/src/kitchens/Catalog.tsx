import { useState } from 'react';
import { View } from 'react-native';
import { formatKitchenTime, type KitchenProvider, type MealBatch } from '../data/kitchens';
import type { KitchenResult } from '../data/kitchens/submit';
import { formatNumber } from '../lib/format';
import { kitchenPrice } from './price';
import { Action, KitchenText, useKitchenStyles } from './Controls';
import { RequestForm } from './RequestForm';
import { useKitchenCopy } from './copy';
import { availableToCustomer } from './bookingInputs';
import { visibleMealBatches } from './visibleMealBatches';

interface Props {
  service: 'meals' | 'chef';
  providers: KitchenProvider[];
  batches: MealBatch[];
  onSent: (result: KitchenResult, current: boolean) => void;
  refresh: () => void;
}

export function Catalog({ service, providers, batches, onSent, refresh }: Props) {
  const { locale, label } = useKitchenCopy();
  const s = useKitchenStyles();
  const [selected, setSelected] = useState<string | null>(null);
  const common = { onSent, refresh, onClose: () => setSelected(null) };
  if (service === 'chef') {
    const chefs = providers.filter(p => p.offers_chef && p.status === 'approved');
    if (!chefs.length) return <KitchenText>{label('emptyChef')}</KitchenText>;
    return <>{chefs.map(chef => <View key={chef.id} style={s.card}>
      <KitchenText kind="heading">{chef.name}</KitchenText>
      <KitchenText kind="muted">{chef.area}</KitchenText>
      {!!chef.bio && <KitchenText>{chef.bio}</KitchenText>}
      {selected === chef.id ? <RequestForm {...common} provider={chef} />
        : <Action icon="chef" label={label('chefAction')} context={chef.name} onPress={() => setSelected(chef.id)} />}
    </View>)}</>;
  }

  const active = visibleMealBatches(providers, batches, Date.now());
  if (!active.length) return <KitchenText>{label('emptyMeals')}</KitchenText>;
  return <>{active.map(({ batch, cook }) => {
    const remaining = availableToCustomer(batch);
    if (remaining === null) return <View key={batch.id} style={s.card}>
      <KitchenText kind="heading">{batch.title}</KitchenText>
      <KitchenText kind="muted">{label('loadError')}</KitchenText>
      <Action secondary icon="refresh" label={label('refresh')} onPress={refresh} />
    </View>;
    return <View key={batch.id} style={s.card}>
      <KitchenText kind="heading">{batch.title}</KitchenText>
      <KitchenText>{cook.name} · {cook.area}</KitchenText>
      {!!batch.description && <KitchenText>{batch.description}</KitchenText>}
      <KitchenText kind="muted">{batch.allergens ? label('allergens') + ' · ' + batch.allergens : label('missingAllergens')}</KitchenText>
      <KitchenText>{kitchenPrice(batch.price_egp, locale)} · {label('price')}</KitchenText>
      <KitchenText>{label('available')} · {formatNumber(batch.portions_left, locale)}</KitchenText>
      <KitchenText>{label('customerLimit')} · {formatNumber(batch.max_per_customer, locale)}</KitchenText>
      {remaining > 0 && remaining < batch.max_per_customer &&
        <KitchenText>{label('canOrder')} · {formatNumber(remaining, locale)}</KitchenText>}
      <KitchenText>{label('cutoff')} · {formatKitchenTime(batch.cutoff_at, locale)}</KitchenText>
      <KitchenText>{label('ready')} · {formatKitchenTime(batch.ready_at, locale)}</KitchenText>
      {remaining === 0 ? <KitchenText kind="muted">{label('limitReached')}</KitchenText>
        : selected === batch.id ? <RequestForm {...common} provider={cook} batch={batch} />
        : <Action icon="mealReady" label={label('mealAction')} context={batch.title + ' · ' + cook.name} onPress={() => setSelected(batch.id)} />}
    </View>;
  })}</>;
}
