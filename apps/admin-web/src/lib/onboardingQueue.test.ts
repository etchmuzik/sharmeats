import { describe, expect, it, vi } from 'vitest';

import { loadOnboardingQueue, missingForApproval } from './onboardingQueue';

const submittedRow = {
  id: 'restaurant-1',
  name: 'Submitted Kitchen',
  zone: 'Naama Bay',
  phone: '+20-100',
  created_at: '2026-08-29T10:00:00.000Z',
  onboarding_status: 'submitted' as const,
  onboarding_rejection_reason: null,
  commission_pct: 12.5,
};

describe('loadOnboardingQueue', () => {
  it('uses the MFA-gated exact-projection RPC instead of a direct restaurants query', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [submittedRow], error: null });

    await expect(loadOnboardingQueue({ rpc }, 'submitted')).resolves.toEqual({
      data: [submittedRow],
      error: null,
    });
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith('admin_onboarding_queue', { p_status: 'submitted' });
  });

  it('keeps a queue RPC failure visible to the page instead of showing an empty queue', async () => {
    const failure = new Error('MFA_REQUIRED');
    const rpc = vi.fn().mockResolvedValue({ data: null, error: failure });

    await expect(loadOnboardingQueue({ rpc }, 'rejected')).resolves.toEqual({
      data: [],
      error: failure,
    });
    expect(rpc).toHaveBeenCalledWith('admin_onboarding_queue', { p_status: 'rejected' });
  });
});

describe('missingForApproval', () => {
  const complete = {
    terms_accepted: true, payout_ready: true, login_ready: true, docs_approved: 3, priced_items: 5, visible: false,
  };

  it('is empty only when every approval requirement is met', () => {
    expect(missingForApproval(complete)).toEqual([]);
  });

  it('asks for the map pin only when the database says it is missing', () => {
    expect(missingForApproval({ ...complete, location_set: true })).toEqual([]);
    expect(missingForApproval({ ...complete, location_set: false })).toEqual(['the pin on the map']);
  });

  it('lists every missing step at once', () => {
    expect(missingForApproval({
      terms_accepted: false, payout_ready: false, login_ready: false, docs_approved: 1, priced_items: 0, visible: false,
    })).toEqual([
      'an owner or manager login with a confirmed email', 'accepted partner terms', 'payout details from the owner',
      'approved documents (1 of 3)', 'at least one available dish with a price',
    ]);
  });

  it('leaves the papers out only when the database says they are not needed', () => {
    expect(missingForApproval({ ...complete, docs_approved: 0, docs_required: false })).toEqual([]);
    expect(missingForApproval({ ...complete, docs_approved: 0, docs_required: true })).toEqual(['approved documents (0 of 3)']);
    expect(missingForApproval({ ...complete, docs_approved: 0 })).toEqual(['approved documents (0 of 3)']);
  });
});
