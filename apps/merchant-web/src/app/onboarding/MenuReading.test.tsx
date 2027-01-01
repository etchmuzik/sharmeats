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
const retry = () => screen.getByRole('button', { name: 'Retry confirmation' });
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
  fireEvent.click(retry());
  expect(await screen.findByText(/“Tawook” is already on your menu/)).toBeTruthy();
  expect(state.rpc.mock.calls[0][1].p_request).toBe(state.rpc.mock.calls[1][1].p_request);
  cleanup();
  open();
  expect(await screen.findByText('We found 2 dishes')).toBeTruthy();
  expect(state.read).toHaveBeenCalledOnce(); // Kept on this device, not read again.
  expect(compared().checked).toBe(false);
  fireEvent.change(screen.getByDisplayValue('Tawook'), { target: { value: 'Chicken' } });
  fireEvent.click(compared());
  fireEvent.click(confirm());
  await screen.findByText('Confirmed. 2 dishes are on your menu.');
  expect(state.rpc.mock.calls[2][1].p_request).not.toBe(state.rpc.mock.calls[0][1].p_request);
  expect(state.rpc.mock.calls[2][1].p_dishes[1].name).toBe('Chicken');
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
  fireEvent.click(retry());
  await waitFor(() => expect(props.onConfirmed).toHaveBeenCalledOnce());

  // The queue still shows the original file as unused until its refresh completes.
  expect(state.rpc.mock.calls[1]).toEqual(state.rpc.mock.calls[0]);
  expect(state.read).toHaveBeenCalledOnce();
  expect(screen.getByText('Confirmed. 2 dishes are on your menu.')).toBeTruthy();
  expect(localStorage.getItem('sharmeats.menu-reading.r1')).toBeNull();
});

it('locks edits during saving and retries the same prices and labels after a dropped reply and reload', async () => {
  let fail!: () => void;
  state.rpc.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('offline')); }));
  open();
  await screen.findByText('We found 2 dishes');
  fireEvent.change(screen.getByLabelText('Section name'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Price of Tawook'), { target: { value: '240' } });
  const previousRequest = JSON.parse(localStorage.getItem('sharmeats.menu-reading.r1')!).request;
  fireEvent.click(compared());
  fireEvent.click(confirm());
  expect(state.rpc.mock.calls[0][1].p_request).not.toBe(previousRequest);
  expect(screen.getByLabelText('Section name')).toBeDisabled();
  expect(screen.getByLabelText('Price of Tawook')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Remove Kofta' })).toBeDisabled();
  expect(screen.queryByText('Throw this list away')).toBeNull();
  expect(screen.getByText('Saving…')).toBeDisabled();
  fail();
  await screen.findByText(/may already be saved/);
  expect(screen.getByLabelText('Price of Tawook')).toBeDisabled();
  expect(screen.queryByRole('checkbox')).toBeNull();
  cleanup();

  // A committed import marks files used, even if the response never reached the browser.
  state.snapshot = { ...state.snapshot, files: [file('front', true), file('back')] };
  localStorage.setItem('sharmeats.merchant.language', 'ar');
  const props = open({ hasMenu: true });
  const again = await screen.findByRole('button', { name: 'أعد التأكيد' });
  expect(screen.getByLabelText('سعر Tawook')).toBeDisabled();
  expect(screen.queryByText(/اقرأ الملفات الجديدة/)).toBeNull();
  expect(state.rpc).toHaveBeenCalledOnce();
  fireEvent.click(again);
  await waitFor(() => expect(props.onConfirmed).toHaveBeenCalledOnce());
  expect(state.rpc.mock.calls[1]).toEqual(state.rpc.mock.calls[0]);
  expect(state.rpc.mock.calls[1][1].p_dishes[1]).toMatchObject({ price: 240, section: 'Menu' });
  expect(state.rpc.mock.calls[1][1].p_size_name).toBe('Size');
  expect(state.read).toHaveBeenCalledOnce();
  expect(localStorage.getItem('sharmeats.menu-reading.r1')).toBeNull();
});

it('does not report a mismatched receipt as success or discard the submitted list', async () => {
  state.rpc.mockResolvedValueOnce({ data: 1, error: null });
  const props = open();
  await screen.findByText('We found 2 dishes');
  fireEvent.click(screen.getByRole('button', { name: 'Tawook is right' }));
  fireEvent.click(compared());
  fireEvent.click(confirm());
  await screen.findByText(/saved count could not be verified/);
  expect(props.onConfirmed).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Price of Kofta')).toBeDisabled();
  expect(retry()).toBeEnabled();
});

it('will not send when the browser cannot persist a retry', async () => {
  open();
  await screen.findByText('We found 2 dishes');
  fireEvent.click(screen.getByRole('button', { name: 'Tawook is right' }));
  fireEvent.click(compared());
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  try {
    fireEvent.click(confirm());
    expect(screen.getByText(/Allow site storage/)).toBeTruthy();
    expect(state.rpc).not.toHaveBeenCalled();
  } finally {
    full.mockRestore();
  }
  fireEvent.click(confirm());
  await screen.findByText('Confirmed. 2 dishes are on your menu.');
});

it('keeps the page usable when access to site storage itself is blocked', async () => {
  const blocked = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
  try {
    open();
    await screen.findByText(/Allow site storage/);
    expect(screen.getByLabelText('Price of Tawook')).toBeEnabled();
    expect(state.rpc).not.toHaveBeenCalled();
  } finally {
    blocked.mockRestore();
  }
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
