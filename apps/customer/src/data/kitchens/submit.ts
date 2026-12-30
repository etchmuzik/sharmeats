import AsyncStorage from '@react-native-async-storage/async-storage';
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import type { ChefRequest, MealRequest } from './types';

export type KitchenDraft = Omit<MealRequest, 'request_id'> | Omit<ChefRequest, 'request_id'>;
export type KitchenResult = 'submitted' | 'recovered';

interface SubmissionApi {
  myBookings: (owner: string) => Promise<{ id: string }[]>;
  requestMeal: (data: MealRequest, owner: string) => Promise<string>;
  requestChef: (data: ChefRequest, owner: string) => Promise<string>;
}

const inFlight = new Map<string, Promise<KitchenResult>>();

// The database uses request_id as the booking ID. Only the digest and random ID
// survive a restart. Addresses, phone numbers, notes and user IDs stay out of storage.
export async function submitKitchenRequest(
  owner: string, draft: KitchenDraft, api: SubmissionApi,
): Promise<KitchenResult> {
  if (!owner) throw new Error('AUTH_REQUIRED');
  // Keep the v1 key across phone edits and upgrades. An earlier submission
  // may already be booked, in which case its original contact details apply.
  const identity = 'batch_id' in draft
    ? ['meal', draft.batch_id, draft.quantity]
    : ['chef', draft.provider_id, draft.service_at, draft.hours, draft.guests];
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256,
    JSON.stringify([owner, ...identity, draft.location, draft.details]));
  const key = 'kitchen-request:v1:' + digest;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const submit = async (): Promise<KitchenResult> => {
    const pending = await AsyncStorage.getItem(key);
    const id = pending ?? randomUUID();
    // A failed lookup must leave the retry ID intact. Never substitute a fresh
    // ID when the previous request may already have reserved portions.
    const found = pending !== null && (await api.myBookings(owner)).some(item => item.id === id);
    if (!found) {
      if (pending === null) await AsyncStorage.setItem(key, id);
      const receipt = 'batch_id' in draft
        ? await api.requestMeal({ ...draft, request_id: id }, owner)
        : await api.requestChef({ ...draft, request_id: id }, owner);
      if (receipt !== id) throw new Error('KITCHEN_RECEIPT_MISMATCH');
    }
    // A cleanup failure leaves a safe ID to reconcile against My requests.
    await AsyncStorage.removeItem(key).catch(() => undefined);
    return found ? 'recovered' : 'submitted';
  };
  const submission = submit();
  inFlight.set(key, submission);
  try { return await submission; } finally { inFlight.delete(key); }
}
