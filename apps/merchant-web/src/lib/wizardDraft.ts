/**
 * Onboarding wizard draft: localStorage persistence + per-step validation.
 * Pure functions (storage injected) so vitest covers them without a DOM.
 */
import { inSharm } from './mapLocation';
import type { RestaurantApplication } from './onboarding';

const KEY = 'sharmeats-merchant-onboarding-draft';

function isDraftShaped(v: unknown): v is Partial<WizardDraft> {
  if (typeof v !== 'object' || v === null) return false;

  const obj = v as Record<string, unknown>;
  const empty = emptyDraft();

  for (const key of Object.keys(obj)) {
    if (!(key in empty)) continue; // Skip unknown keys

    const val = obj[key];
    const emptyVal = empty[key as keyof WizardDraft];

    // Validate type compatibility
    if (typeof emptyVal === 'string' && typeof val !== 'string') return false;
    if (typeof emptyVal === 'boolean' && typeof val !== 'boolean') return false;
    if (typeof emptyVal === 'number' && (typeof val !== 'number' || !Number.isFinite(val))) return false;
    if (Array.isArray(emptyVal)) {
      if (!Array.isArray(val)) return false;
      if (!val.every((item) => typeof item === 'string')) return false;
    }
    if ((key === 'lat' || key === 'lng') && val !== null && (typeof val !== 'number' || !Number.isFinite(val))) return false;
    if (key === 'payoutMethod' && val !== 'bank' && val !== 'wallet' && val !== 'later') return false;
  }

  return true;
}

export interface WizardDraft {
  name: string;
  description: string;
  cuisines: string[];
  phone: string;
  address: string;
  isOpen24h: boolean;
  prepLow: number;
  prepHigh: number;
  zone: string;
  lat: number | null;
  lng: number | null;
  /** 'later' sends the application without payout details; the owner adds them before approval. */
  payoutMethod: 'bank' | 'wallet' | 'later';
  payoutBankName: string;
  payoutIban: string;
  payoutWallet: string;
  payoutHolder: string;
  termsAccepted: boolean;
}

export function emptyDraft(): WizardDraft {
  return {
    name: '', description: '', cuisines: [], phone: '', address: '',
    isOpen24h: false, prepLow: 15, prepHigh: 30,
    zone: '', lat: null, lng: null,
    payoutMethod: 'wallet', payoutBankName: '', payoutIban: '', payoutWallet: '',
    payoutHolder: '', termsAccepted: false,
  };
}

// Shared kitchen browsers must never retain payment instructions or consent.
const privateFields = {
  payoutHolder: '', payoutWallet: '', payoutBankName: '', payoutIban: '', termsAccepted: false,
};

export function loadDraft(storage: Pick<Storage, 'getItem'>): WizardDraft {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return emptyDraft();
    const parsed = JSON.parse(raw);
    if (!isDraftShaped(parsed)) return emptyDraft();
    const draft: WizardDraft = { ...emptyDraft(), ...parsed, ...privateFields };
    // Older drafts could hold half-typed coordinates; the map starts fresh instead.
    if (draft.lat === null || draft.lng === null || !inSharm({ lat: draft.lat, lng: draft.lng })) {
      draft.lat = null;
      draft.lng = null;
    }
    return draft;
  } catch {
    return emptyDraft();
  }
}

export function saveDraft(storage: Pick<Storage, 'setItem'>, draft: WizardDraft): void {
  storage.setItem(KEY, JSON.stringify({ ...draft, ...privateFields }));
}

export function clearDraft(storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(KEY);
}

function normalizeMobile(value: string) {
  return value.replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) % 16)).replace(/[\s().-]/g, '');
}

export function validateStep(step: 1 | 2 | 3 | 4 | 5, d: WizardDraft): string | null {
  switch (step) {
    case 1: {
      if (d.name.trim().length < 2) return 'Please enter your restaurant name.';
      if (d.phone.trim().length < 6) return 'Please enter a contact phone number.';
      return null;
    }
    case 2: {
      if (!d.zone) return 'Pick your area.';
      // A written address is enough to apply; the pin is required before publication (mig 316).
      if (d.lat == null || d.lng == null) {
        return d.address.trim().length >= 5 ? null : 'Add your address, or put the pin on the map.';
      }
      if (!inSharm({ lat: d.lat, lng: d.lng })) return 'That location looks outside Sharm el-Sheikh.';
      return null;
    }
    case 3: {
      if (d.payoutMethod === 'later') return null;
      if (d.payoutHolder.trim() === '') {
        return d.payoutMethod === 'bank'
          ? 'Enter the bank account holder, bank name and IBAN.'
          : 'Enter the wallet number and account holder.';
      }
      if (d.payoutMethod === 'bank' && (d.payoutBankName.trim() === '' || !/^EG[0-9]{27}$/.test(d.payoutIban.replace(/\s/g, '').toUpperCase())))
        return 'Enter your bank name and IBAN.';
      if (d.payoutMethod === 'wallet' && !/^(?:\+20|0020|20|0)?1[0125]\d{8}$/.test(normalizeMobile(d.payoutWallet)))
        return 'Enter your wallet number.';
      return null;
    }
    case 4:
      return null; // The menu can always wait.
    case 5:
      return d.termsAccepted ? null : 'Please accept the partner terms to submit.';
  }
}

export function draftToApplication(d: WizardDraft): RestaurantApplication {
  return {
    name: d.name.trim(),
    description: d.description.trim(),
    cuisines: d.cuisines,
    phone: d.phone.trim(),
    address: d.address.trim(),
    zone: d.zone,
    lat: d.lat,
    lng: d.lng,
    isOpen24h: d.isOpen24h,
    prepLow: d.prepLow,
    prepHigh: d.prepHigh,
    payoutMethod: d.payoutMethod === 'later' ? '' : d.payoutMethod,
    payoutBankName: d.payoutMethod === 'bank' ? d.payoutBankName.trim() : '',
    payoutIban: d.payoutMethod === 'bank' ? d.payoutIban.replace(/\s/g, '').toUpperCase() : '',
    payoutWallet: d.payoutMethod === 'wallet' ? normalizeMobile(d.payoutWallet) : '',
    payoutHolder: d.payoutMethod === 'later' ? '' : d.payoutHolder.trim(),
  };
}
