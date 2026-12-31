import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { MenuReading } from './MenuReading';

const state = vi.hoisted(() => ({ on: true as unknown, rpc: vi.fn(), read: vi.fn(), can: true, snapshot: { files: [] as unknown[], loadFailed: false, sending: [] as unknown[] }, load: vi.fn() }));
vi.mock('@/lib/supabase/client', () => {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: state.on === undefined ? null : { value: state.on } }) };
  return { createSupabaseBrowserClient: () => ({ from: () => query, rpc: state.rpc, storage: { from: () => ({ download: async () => ({ data: new Blob(['x']), error: null }) }) } }) };
});
vi.mock('./MenuFiles', () => ({ useMenuQueue: () => ({ subscribe: () => () => undefined, snapshot: () => state.snapshot, load: state.load }) }));
vi.mock('@sharmeats/menu-read', () => {
  class MenuReadError extends Error { constructor(readonly problem: string) { super(problem); } }
  return { DOWNLOAD_MB: 10, MenuReadError, canReadMenus: () => state.can, readMenuFile: state.read };
});

const area = { left: 0, top: 0, right: 1, bottom: 1 };
const dish = (name: string, value: number | null, sure = true) => ({ name, description: '', nameSure: true, area, picture: 'data:image/jpeg;base64,AA', prices: [{ label: '', value, sure }] });
const file = (id: string, used = false) => ({ id, file_name: `${id}.jpg`, kind: 'photo', storage_path: `u/r/${id}.jpg`, created_at: '', used });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('sharmeats.merchant.language', 'en');
  state.on = true; state.can = true;
  state.snapshot = { files: [file('front')], loadFailed: false, sending: [] };
  state.rpc.mockReset().mockResolvedValue({ data: 2, error: null });
  state.read.mockReset().mockResolvedValue({ sections: [{ name: 'Grills', dishes: [dish('Kofta', 215), dish('Tawook', 24, false)] }], pagesLeftOut: 0 });
});
afterEach(cleanup);
const open = (over: Partial<Parameters<typeof MenuReading>[0]> = {}) => {
  const props = { restaurantId: 'r1', visible: false, hasMenu: false, onToConfirm: vi.fn(), onConfirmed: vi.fn(), ...over };
  render(<MerchantLanguageProvider><MenuReading {...props} /></MerchantLanguageProvider>);
  return props;
};
const confirm = () => screen.getByRole('button', { name: /^Confirm \d+ dishes$/ }) as HTMLButtonElement;
const compared = () => screen.getByLabelText('I compared every price with my menu') as HTMLInputElement;

it('reads by itself, and saves only what the owner settled and compared', async () => {
  const props = open();
  expect(await screen.findByText('We found 2 dishes')).toBeTruthy();
  expect(props.onToConfirm).toHaveBeenLastCalledWith(2);
  expect(compared().disabled).toBe(true);
  expect(state.rpc).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Price of Tawook'), { target: { value: '240' } });
  fireEvent.click(compared());
  expect(confirm().disabled).toBe(false);
  // A change after comparing asks for it again.
  fireEvent.change(screen.getByLabelText('Price of Kofta'), { target: { value: '220' } });
  expect(confirm().disabled).toBe(true);
  fireEvent.click(compared());
  fireEvent.click(confirm());
  await waitFor(() => expect(props.onConfirmed).toHaveBeenCalledOnce());
  expect(state.rpc).toHaveBeenCalledExactlyOnceWith('confirm_read_menu', { p_request: expect.any(String), p_restaurant_id: 'r1', p_file_ids: ['front'], p_size_name: 'Size',
    p_dishes: [{ section: 'Grills', name: 'Kofta', description: '', price: 220, sizes: [] }, { section: 'Grills', name: 'Tawook', description: '', price: 240, sizes: [] }] });
  expect(localStorage.getItem('sharmeats.menu-reading.r1')).toBeNull();
});

it('keeps the list and its request number when saving fails', async () => {
  state.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } }).mockResolvedValueOnce({ data: null, error: { message: 'CSV_IMPORT_INVALID: row 3 item already exists in section "Grills"' } });
  open();
  await screen.findByText('We found 2 dishes');
  fireEvent.click(screen.getByRole('button', { name: 'Tawook is right' }));
  fireEvent.click(compared());
  fireEvent.click(confirm());
  expect(await screen.findByText(/Your list is still here/)).toBeTruthy();
  fireEvent.click(confirm());
  expect(await screen.findByText(/“Tawook” is already on your menu/)).toBeTruthy();
  expect(state.rpc.mock.calls[0][1].p_request).toBe(state.rpc.mock.calls[1][1].p_request);
  cleanup();
  open();
  expect(await screen.findByText('We found 2 dishes')).toBeTruthy();
  expect(state.read).toHaveBeenCalledOnce(); // Kept on this device, not read again.
});

it('keeps confirmation after retrying a restored draft while the file list refreshes', async () => {
  open();
  await screen.findByText('We found 2 dishes');
  cleanup();

  const props = open();
  await screen.findByText('We found 2 dishes');
  state.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tawook is right' }));
  fireEvent.click(compared());
  fireEvent.click(confirm());
  await screen.findByText(/Your list is still here/);
  fireEvent.click(confirm());
  await waitFor(() => expect(props.onConfirmed).toHaveBeenCalledOnce());

  // The queue still shows the original file as unused until its refresh completes.
  expect(state.rpc.mock.calls[1]).toEqual(state.rpc.mock.calls[0]);
  expect(state.read).toHaveBeenCalledOnce();
  expect(screen.getByText('Confirmed. 2 dishes are on your menu.')).toBeTruthy();
  expect(localStorage.getItem('sharmeats.menu-reading.r1')).toBeNull();
});

it('shows nothing while switched off', async () => {
  for (const off of [false, undefined, 'true']) {
    state.on = off;
    open();
    await new Promise(done => setTimeout(done, 20));
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
  }
  expect(state.read).not.toHaveBeenCalled();
});

it('waits for a tap when dishes exist, when files are still on their way, and after a reading that broke off', async () => {
  open({ hasMenu: true });
  expect(await screen.findByRole('button', { name: 'Make my dishes from these files' })).toBeTruthy();
  cleanup();
  state.snapshot = { ...state.snapshot, sending: [{ key: 'k', state: 'sending' }] };
  open();
  await new Promise(done => setTimeout(done, 20));
  cleanup();
  state.snapshot = { ...state.snapshot, sending: [] };
  localStorage.setItem('sharmeats.menu-reading.r1.busy', '1');
  open();
  expect(await screen.findByText(/Reading stopped halfway last time/)).toBeTruthy();
  expect(state.read).not.toHaveBeenCalled();
});

it('says so when a photo gives nothing, when the phone cannot read, and when a file behind the list is gone', async () => {
  state.read.mockResolvedValueOnce({ sections: [], pagesLeftOut: 0 });
  open();
  expect(await screen.findByText(/We found no prices in file 1/)).toBeTruthy();
  cleanup(); localStorage.clear(); localStorage.setItem('sharmeats.merchant.language', 'en');
  state.read.mockResolvedValueOnce({ sections: [], pagesLeftOut: 0, pagesUnclear: 1 });
  open();
  expect(await screen.findByText(/too decorative or blurred to read safely, so no dishes were made/)).toBeTruthy();
  cleanup(); localStorage.clear(); localStorage.setItem('sharmeats.merchant.language', 'en');
  state.read.mockRejectedValueOnce(new Error('out of memory'));
  open();
  expect(await screen.findByText(/did not work on this phone/)).toBeTruthy();
  expect(localStorage.getItem('sharmeats.menu-reading.r1.busy')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Make my dishes from these files' }));
  await screen.findByText('We found 2 dishes');
  cleanup();
  state.snapshot = { ...state.snapshot, files: [file('front', true)] };
  open();
  expect(await screen.findByText(/can no longer be confirmed/)).toBeTruthy();
});
