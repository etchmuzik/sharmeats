import { useRef, useState } from 'react';
import { View } from 'react-native';
import { PrimaryButton } from '../components/PrimaryButton';
import { cairoLocalToIso, kitchens, newKitchenRequestId } from '../data/kitchens';
import { KitchenDateField } from './KitchenDateField';
import { KitchenText, Field, useKitchenStyles } from './Controls';
import { useProviderLanguage } from './providerControls';
import { numericInput } from './providerActions';
import type { ProviderAction } from './ProviderApplicationForm';

const blank = { title: '', description: '', allergens: '', price: '', portions: '', cutoffDay: '', cutoffTime: '', readyDay: '', readyTime: '' };

export function ProviderBatchForm({ busy, perform }: { busy: boolean; perform: ProviderAction }) {
  const { word } = useProviderLanguage();
  const styles = useKitchenStyles();
  const [draft, setDraft] = useState(blank);
  const [invalid, setInvalid] = useState(false);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);

  function field(key: keyof typeof draft) {
    return { value: draft[key], editable: !busy, onChangeText: (v: string) => {
      setDraft(old => ({ ...old, [key]: v }));
      setInvalid(false);
    } };
  }

  async function publish() {
    const cutoff = cairoLocalToIso(draft.cutoffDay, draft.cutoffTime);
    const ready = cairoLocalToIso(draft.readyDay, draft.readyTime);
    const price = numericInput(draft.price);
    const portions = numericInput(draft.portions);
    if (!draft.title.trim() || !draft.allergens.trim() ||
        !cutoff || !ready || Date.parse(cutoff) <= Date.now() || Date.parse(ready) <= Date.parse(cutoff) ||
        !Number.isFinite(price) || price <= 0 || price > 1000000 || !Number.isInteger(portions) || portions < 1 || portions > 500) {
      setInvalid(true);
      return;
    }
    const payload = { title: draft.title.trim(), description: draft.description.trim(), allergens: draft.allergens.trim(),
      price_egp: price, portions, cutoff_at: cutoff, ready_at: ready };
    const fingerprint = JSON.stringify(payload);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: newKitchenRequestId() };
    const requestId = attempt.current.key;
    await perform(() => kitchens.publishBatch({ ...payload, request_id: requestId }), () => {
      setDraft(blank);
      setInvalid(false);
      attempt.current = null;
    });
  }

  return <View style={styles.stack}>
    <KitchenText kind="heading">{word('batch')}</KitchenText>
    <KitchenText>{word('mealTerms')}</KitchenText>
    <Field maxLength={160} label={word('dish')} {...field('title')} />
    <Field maxLength={2000} label={word('description')} {...field('description')} multiline />
    <Field maxLength={1000} label={word('allergens')} {...field('allergens')} multiline />
    <Field label={word('price')} {...field('price')} keyboardType="decimal-pad" />
    <Field label={word('qty')} {...field('portions')} keyboardType="number-pad" />
    <KitchenDateField label={word('cutoff') + ' · ' + word('date')} {...field('cutoffDay')} />
    <Field label={word('cutoff') + ' · ' + word('time')} {...field('cutoffTime')} placeholder="HH:mm" />
    <KitchenDateField label={word('ready') + ' · ' + word('date')} {...field('readyDay')} minimum={draft.cutoffDay} />
    <Field label={word('ready') + ' · ' + word('time')} {...field('readyTime')} placeholder="HH:mm" />
    {invalid && <KitchenText kind="error">{word('invalid')}</KitchenText>}
    <PrimaryButton icon="mealReady" label={word('publish')} disabled={busy} onPress={publish} />
  </View>;
}
