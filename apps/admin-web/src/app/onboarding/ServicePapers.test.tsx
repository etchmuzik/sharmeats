// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ServiceReadiness } from '@/lib/onboardingQueue';
import { ServicePapers } from './ServicePapers';

const rpc = vi.hoisted(() => vi.fn(async () => ({ error: null })));
const toast = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('../Toast', () => ({ useToast: () => toast }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); rpc.mockClear(); });

const pharmacy: ServiceReadiness = { service: 'pharmacy', stage: 'private', required_docs: null, fee_gaps: ['old_market'], visible_shops: 0, shops: [] };

it('says that nothing is decided, fixes only the pharmacy licence and names the areas without a matching fee', () => {
  render(<ServicePapers readiness={pharmacy} onSaved={async () => {}} />);
  expect(screen.getByText('Pharmacy: papers not decided yet.')).toBeTruthy();
  expect(screen.getByText(/missing or not the same as Food’s in old market/)).toBeTruthy();
  const ticked = () => (screen.getAllByRole('checkbox') as HTMLInputElement[]).filter((box) => box.checked).map((box) => box.parentElement?.textContent);
  expect(ticked()).toEqual(['Pharmacy licence']);
  expect((screen.getByLabelText('Pharmacy licence') as HTMLInputElement).disabled).toBe(true);
  cleanup();
  render(<ServicePapers readiness={{ ...pharmacy, service: 'grocery' }} onSaved={async () => {}} />);
  expect(ticked()).toEqual([]);
  expect((screen.getByRole('button', { name: 'Ask for these first' }) as HTMLButtonElement).disabled).toBe(true);
});

it('lets a grocery open without papers, but never a pharmacy', () => {
  render(<ServicePapers readiness={pharmacy} onSaved={async () => {}} />);
  expect(screen.queryByRole('button', { name: 'No papers first' })).toBeNull();
  cleanup();
  render(<ServicePapers readiness={{ ...pharmacy, service: 'grocery' }} onSaved={async () => {}} />);
  expect(screen.getByRole('button', { name: 'No papers first' })).toBeTruthy();
});

it('saves only the papers that were ticked, after a confirmation', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const saved = vi.fn(async () => {});
  render(<ServicePapers readiness={pharmacy} onSaved={saved} />);
  fireEvent.click(screen.getByLabelText('Pharmacist’s licence'));
  fireEvent.click(screen.getByRole('button', { name: 'Ask for these first' }));
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Ask for these first' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(rpc).toHaveBeenCalledWith('admin_decide_service_papers', { p_vertical_id: 'pharmacy', p_required_docs: ['pharmacy_license', 'pharmacist_license'] });
  expect(confirm.mock.calls[0][0]).toContain('Pharmacy licence');
});

it('spells out the steps after a service goes public, and names the login that decides for a pharmacy', async () => {
  rpc.mockResolvedValueOnce({ error: { message: 'OWNER_REQUIRED' } } as never);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<ServicePapers readiness={{ ...pharmacy, fee_gaps: [] }} onSaved={async () => {}} />);
  expect(screen.getAllByRole('listitem', { hidden: true }).map((line) => line.textContent)).toEqual([
    expect.stringContaining('Approve and publish closed again'), expect.stringContaining('Open for orders'), expect.stringContaining('as a customer')]);
  fireEvent.click(screen.getByRole('button', { name: 'Ask for these first' }));
  await waitFor(() => expect(toast.toast).toHaveBeenCalledWith(expect.stringContaining('platform owner’s login'), 'error'));
});
