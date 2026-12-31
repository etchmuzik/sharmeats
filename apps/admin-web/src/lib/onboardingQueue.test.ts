import { describe, expect, it, vi } from 'vitest';

import { launchChecks, type LaunchChecklist, loadOnboardingQueue, missingForApproval } from './onboardingQueue';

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

  it('names what only a grocery or pharmacy waits for', () => {
    const shop = { ...complete, service: 'pharmacy' as const, docs_decided: true, docs_approved: 0, required_docs: [], missing_docs: [], fee_gaps: [] };
    expect(missingForApproval(shop)).toEqual([]);
    expect(missingForApproval({ ...shop, docs_decided: false })).toEqual(['your decision on which papers a pharmacy must show']);
    expect(missingForApproval({ ...shop, missing_docs: ['pharmacy_license', 'tax_card'] })).toEqual(['approved papers (Pharmacy licence, Tax card)']);
    expect(missingForApproval({ ...shop, signed_off: false, priced_items: 0 })).toEqual(['your sign-off of its papers', 'at least one product that you have reviewed and the owner has on sale']);
    expect(missingForApproval({ ...shop, priced_items: 0, reviewed_off_sale: 2 })).toEqual(['a product you reviewed put back on sale, by the owner on their Menu page']);
    expect(missingForApproval({ ...shop, priced_items: 0, reviewed_off_sale: 2, options_sold_out: 1 })).toEqual(['the required options of a product back in stock, by the owner']);
    expect(missingForApproval({ ...shop, service: 'grocery', priced_items: 0, fee_gaps: ['old_market', 'nabq'], sample: true })).toEqual([
      'at least one product that you have reviewed and the owner has on sale', 'delivery fees that match Food’s for old market, nabq', 'a real shop, because this one is sample data',
    ]);
  });
});

describe('launchChecks', () => {
  const area = (name: string, over = {}) => ({ area: name, in_reach: true, fee: true, dispatch: 'manual', ...over });
  const ready: LaunchChecklist = {
    shop_alerts: { logins: 1, with_alerts: 1 }, riders: { approved: 2, with_alerts: 1, near_and_free: 1 }, pickup: { pin: true, inside: true }, radius_m: 8000,
    areas: [area('naama'), area('nabq', { in_reach: false })], dispatch: { automatic_areas: 0, staffed_areas: 2, staff: 1, automatic_running: true }, todo: [],
  };
  const todo = (list: LaunchChecklist) => launchChecks(list).filter((check) => !check.ok).map((check) => check.text);

  it('has nothing left to do when the database says so, and still names an area that is too far', () => {
    expect(todo(ready)).toEqual([]);
    expect(launchChecks(ready).map((check) => check.text)).toContain('addresses, 1 of 2 areas are within 8 km of the shop. Too far: nabq');
    expect(launchChecks(ready).at(-1)?.text).toBe('dispatch, a person offers orders to riders in 2 of 2 areas, and 1 team login can do it');
  });

  it('puts each open point on its own line', () => {
    expect(todo({ ...ready, pickup: { pin: false, inside: false }, areas: [area('old_market', { fee: false })], todo: ['PICKUP_PIN', 'NO_AREA_IN_REACH', 'AREA_FEES'] })).toEqual([
      'pickup, no pin on the map yet', 'addresses, known once the pin is on the map', 'delivery fees, missing or not the same as Food’s in old market',
    ]);
    expect(todo({ ...ready, dispatch: { automatic_areas: 1, staffed_areas: 1, staff: 2, automatic_running: false }, todo: ['DISPATCH_AUTOMATIC'] })).toEqual([
      'dispatch, a person offers orders to riders in 1 of 2 areas, and 2 team logins can do it; orders go to riders automatically in 1 of 2 areas, and the automatic offers are stopped',
    ]);
  });
});
