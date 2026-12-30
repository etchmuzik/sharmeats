import { describe, expect, it } from 'vitest';
import {
  emptyDraft, loadDraft, saveDraft, clearDraft, validateStep, draftToApplication,
} from './wizardDraft';

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(), key: () => null, length: 0,
  } as Storage;
}

describe('draft persistence', () => {
  it('round-trips through storage', () => {
    const s = memStorage();
    const d = { ...emptyDraft(), name: 'Koshary King', zone: 'naama' };
    saveDraft(s, d);
    expect(loadDraft(s)).toEqual(d);
  });
  it('never persists payout data or a prior acceptance on a shared browser', () => {
    const storage = memStorage();
    saveDraft(storage, { ...emptyDraft(), payoutHolder: 'Private', payoutWallet: '01000000000', termsAccepted: true });
    expect(loadDraft(storage)).toEqual(emptyDraft());
    expect(storage.getItem('sharmeats-merchant-onboarding-draft')).not.toContain('Private');
  });
  it('drops half-typed or faraway coordinates from an older draft', () => {
    const s = memStorage();
    saveDraft(s, { ...emptyDraft(), name: 'Koshary King', lat: 27.9 });
    expect(loadDraft(s)).toMatchObject({ name: 'Koshary King', lat: null, lng: null });
    saveDraft(s, { ...emptyDraft(), lat: 30, lng: 31 });
    expect(loadDraft(s)).toMatchObject({ lat: null, lng: null });
    saveDraft(s, { ...emptyDraft(), lat: 27.9, lng: 34.3 });
    expect(loadDraft(s)).toMatchObject({ lat: 27.9, lng: 34.3 });
  });
  it('corrupt storage yields a fresh draft', () => {
    const s = memStorage();
    s.setItem('sharmeats-merchant-onboarding-draft', '{not json');
    expect(loadDraft(s)).toEqual(emptyDraft());
  });
  it('clearDraft removes it', () => {
    const s = memStorage();
    saveDraft(s, emptyDraft());
    clearDraft(s);
    expect(s.getItem('sharmeats-merchant-onboarding-draft')).toBeNull();
  });
  it('type-corrupt storage yields a fresh draft', () => {
    const s = memStorage();
    s.setItem('sharmeats-merchant-onboarding-draft', JSON.stringify({ name: 12345, phone: '123456' }));
    expect(loadDraft(s)).toEqual(emptyDraft());
  });
});

describe('validateStep', () => {
  it('step 1 requires name and phone', () => {
    expect(validateStep(1, emptyDraft())).toMatch(/name/i);
    const named = { ...emptyDraft(), name: 'Koshary King' };
    expect(validateStep(1, named)).toMatch(/phone/i);
    expect(validateStep(1, { ...named, phone: '+201234567890' })).toBeNull();
  });
  it('step 2 requires an area and either a written address or a pin in Sharm', () => {
    const base = { ...emptyDraft(), name: 'K', phone: '+201234567890' };
    expect(validateStep(2, base)).toMatch(/area/i);
    const zoned = { ...base, zone: 'naama' };
    expect(validateStep(2, zoned)).toMatch(/address/i);
    expect(validateStep(2, { ...zoned, address: '12 King Street' })).toBeNull();
    expect(validateStep(2, { ...zoned, address: '12 King Street', lat: 30.0, lng: 31.2 })).toMatch(/Sharm/i);
    expect(validateStep(2, { ...zoned, lat: 27.91, lng: 34.33 })).toBeNull();
    expect(validateStep(2, { ...zoned, lat: 30.0, lng: 31.2 })).toMatch(/Sharm/i);
  });
  it('step 3 requires payout details for the chosen method', () => {
    const d = { ...emptyDraft(), payoutMethod: 'bank' as const };
    expect(validateStep(3, d)).toMatch(/IBAN|bank/i);
    expect(validateStep(3, { ...d, payoutBankName: 'CIB', payoutIban: 'EG00', payoutHolder: 'Me' })).toMatch(/IBAN/);
    expect(validateStep(3, { ...d, payoutBankName: 'CIB', payoutIban: 'EG' + '1'.repeat(27), payoutHolder: 'Me' })).toBeNull();
    expect(validateStep(3, { ...d, payoutMethod: 'later' as const })).toBeNull();
    const w = { ...emptyDraft(), payoutMethod: 'wallet' as const };
    expect(validateStep(3, w)).toMatch(/wallet/i);
    expect(validateStep(3, { ...w, payoutWallet: '+2010', payoutHolder: 'Me' })).toMatch(/wallet/);
    expect(validateStep(3, { ...w, payoutWallet: '٠١٠٠٠٠٠٠٠٠٠', payoutHolder: 'Me' })).toBeNull();
  });
  it('step 4, the menu, never holds anyone up', () => {
    expect(validateStep(4, emptyDraft())).toBeNull();
  });
  it('step 5 requires terms acceptance', () => {
    expect(validateStep(5, emptyDraft())).toMatch(/terms/i);
    expect(validateStep(5, { ...emptyDraft(), termsAccepted: true })).toBeNull();
  });
});

describe('draftToApplication', () => {
  it('produces trimmed application fields', () => {
    const d = {
      ...emptyDraft(), name: '  Koshary King ', phone: ' +2012 ', zone: 'naama',
      lat: 27.91, lng: 34.33, termsAccepted: true,
    };
    const app = draftToApplication(d);
    expect(app.name).toBe('Koshary King');
    expect(app.phone).toBe('+2012');
    expect(app.lat).toBe(27.91);
  });
});
