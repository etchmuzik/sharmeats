// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MenuFilesPage from './page';

const state = vi.hoisted(() => ({ files: [] as Record<string, unknown>[], rpc: vi.fn(), refuse: null as string | null, reading: false, read: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const toast = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../Toast', () => ({ useToast: () => toast }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }) },
    rpc: state.rpc,
    storage: { from: () => ({ download: async () => ({ data: new Blob(['x']), error: null }), createSignedUrls: async (paths: string[]) => ({ data: paths.map(path => ({ path, signedUrl: `https://files.invalid/${path}` })) }) }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'admin' } }), maybeSingle: async () => ({ data: { value: state.reading } }) }) }) }),
  }),
}));

vi.mock('@sharmeats/menu-read', () => {
  class MenuReadError extends Error { constructor(readonly problem: string) { super(problem); } }
  return { DOWNLOAD_MB: 10, MenuReadError, readMenuFile: state.read };
});

const file = (id: string, over: Record<string, unknown> = {}) => ({
  id, restaurant_id: 'r1', restaurant_name: 'Fixture Grill', visible: false, stage: 'submitted', sender: 'u1', file_name: `${id}.jpg`, kind: 'photo',
  storage_path: `u1/r1/${id}.jpg`, bytes: 2048, created_at: '2026-12-30T10:00:00Z', used_at: null, ...over,
});

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/menu-files');
  state.refuse = null;
  state.reading = false;
  state.read.mockReset();
  state.files = [file('front'), file('back')];
  toast.toast.mockReset();
  state.rpc.mockReset();
  state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'admin_menu_files') return { data: state.files.filter(f => !args.p_restaurant_id || args.p_restaurant_id === f.restaurant_id), error: null };
    if (name === 'admin_mark_menu_files') {
      state.files = state.files.map(entry => ((args.p_ids as string[]).includes(entry.id as string) ? { ...entry, used_at: args.p_used ? 'now' : null } : entry));
      return { data: 1, error: null };
    }
    if (name === 'import_merchant_menu') return { data: null, error: state.refuse ? { message: state.refuse } : null };
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});
afterEach(cleanup);

const imports = () => state.rpc.mock.calls.filter(([name]) => name === 'import_merchant_menu');
async function open() {
  window.history.replaceState(null, '', '/menu-files?restaurant=r1');
  render(<MenuFilesPage />);
  return screen.findByLabelText(/One dish per line/);
}

it('lists who sent a menu, and has nothing to add for someone still signing up', async () => {
  state.files = [file('front'), file('new', { restaurant_id: null, restaurant_name: null, stage: 'not_applied', sender: 'u2' })];
  render(<MenuFilesPage />);
  expect(await screen.findByText('Fixture Grill')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Someone still signing up/ }));
  expect(await screen.findByText(/has not sent an application yet/)).toBeTruthy();
  expect(screen.queryByLabelText(/One dish per line/)).toBeNull();
});

it('adds dishes only after the prices were compared, and again after any change', async () => {
  const box = await open();
  fireEvent.change(box, { target: { value: 'Grills:\nKofta 120\nMixed grill market price' } });
  expect(screen.getByText('120 EGP')).toBeTruthy();
  expect(screen.getByText('Mixed grill market price')).toBeTruthy();
  const add = () => screen.getByRole('button', { name: /^Add 1 dish$/ }) as HTMLButtonElement;
  const compared = () => screen.getByLabelText('I compared every price with the menu') as HTMLInputElement;
  expect(add().disabled).toBe(true);
  fireEvent.click(compared());
  expect(add().disabled).toBe(false);
  fireEvent.change(box, { target: { value: 'Grills:\nKofta 130' } });
  expect(compared().checked).toBe(false);
  expect(add().disabled).toBe(true);
  expect(imports()).toHaveLength(0);

  fireEvent.click(compared());
  fireEvent.click(add());
  await waitFor(() => expect(state.files.map(entry => entry.used_at)).toEqual(['now', null]));
  expect(imports()).toEqual([['import_merchant_menu', { p_restaurant_id: 'r1', p_rows: [
    { section_name: 'Grills', item_name: 'Kofta', description: '', price_egp: 130, image: '', flags: [], is_available: true }] }]]);
  expect((box as HTMLTextAreaElement).value).toBe('');
});

it('keeps the draft on this device and says when nothing was saved', async () => {
  state.refuse = 'CSV_IMPORT_INVALID: row 2 item already exists in section "Grills"';
  fireEvent.change(await open(), { target: { value: 'Grills:\nKofta 120' } });
  cleanup();
  const kept = await open() as HTMLTextAreaElement;
  await waitFor(() => expect(kept.value).toBe('Grills:\nKofta 120')); // Read back just after the box appears.
  fireEvent.click(screen.getByLabelText('I compared every price with the menu'));
  fireEvent.click(screen.getByRole('button', { name: 'Add 1 dish' }));
  expect(await screen.findByText(/Nothing was saved. row 2 item already exists/)).toBeTruthy();
  expect(state.files.every(entry => entry.used_at === null)).toBe(true);
});

it('warns when customers would see the dishes at once', async () => {
  state.files = [file('front', { visible: true, stage: 'live' })];
  fireEvent.change(await open(), { target: { value: 'Kofta 120' } });
  expect(screen.getByText(/already visible, so customers see these dishes as soon as you add them/)).toBeTruthy();
});

it('preserves edits made while reading and ignores results from a file no longer on screen', async () => {
  state.reading = true;
  const box = await open() as HTMLTextAreaElement;
  const result = { sections: [{ name: '', dishes: [{ name: 'Kofta', nameSure: true, prices: [{ label: '', value: 120, sure: true }] }] }], pagesLeftOut: 0 };
  const first = Promise.withResolvers<typeof result>();
  const second = Promise.withResolvers<typeof result>();
  state.read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  fireEvent.click(await screen.findByRole('button', { name: 'Read this file' }));
  await waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
  fireEvent.change(box, { target: { value: 'Tea 20' } });
  fireEvent.click(screen.getByLabelText('I compared every price with the menu'));
  await act(async () => { first.resolve(result); });
  expect(box.value).toBe('Tea 20\nKofta 120');
  expect((screen.getByLabelText('I compared every price with the menu') as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Read this file' }));
  await waitFor(() => expect(state.read).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: '2' }));
  await act(async () => { second.resolve(result); });
  expect(box.value).toBe('Tea 20\nKofta 120');
  expect(imports()).toHaveLength(0);
});

it('reads the file on screen into the draft, leaves unsure prices open, and saves nothing by itself', async () => {
  expect((await open()) && screen.queryByRole('button', { name: 'Read this file' })).toBeNull();
  cleanup();
  state.reading = true;
  const dish = (name: string, value: number | null, sure: boolean) => ({ name, description: '', nameSure: true, area: { left: 0, top: 0, right: 1, bottom: 1 }, picture: null, prices: [{ label: '', value, sure }] });
  state.read.mockResolvedValue({ sections: [{ name: 'Grills', dishes: [dish('Kofta', 120, true), dish('Tawook', 24, false)] }], pagesLeftOut: 0 });
  const box = await open() as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'Tea 10' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Read this file' }));
  await waitFor(() => expect(box.value).toBe('Tea 10\nGrills:\nKofta 120\nTawook ?'));
  expect(screen.getByText(/Not sure about these/).parentElement!.textContent).toContain('Tawook: 24');
  expect(screen.getByRole('button', { name: /^Add 2 dishes$/ })).toBeTruthy();
  expect(imports()).toHaveLength(0);
  state.read.mockRejectedValue(new Error('no memory'));
  fireEvent.click(screen.getByRole('button', { name: 'Read this file' }));
  expect(await screen.findByText(/could not be read here/)).toBeTruthy();
});

it('requests only the target menu, even for restaurants with the same name', async () => {
  state.files = [file('first'), file('second', { restaurant_id: 'r2', storage_path: 'u2/r2/second.jpg' })];
  window.history.replaceState(null, '', '/menu-files/?restaurant=r2');
  render(<MenuFilesPage />);
  await screen.findByLabelText(/One dish per line/);
  expect(state.rpc).toHaveBeenCalledWith('admin_menu_files', { p_restaurant_id: 'r2' });
  fireEvent.click(screen.getByRole('button', { name: 'All menus' }));
  expect(await screen.findAllByRole('button', { name: /Fixture Grill/ })).toHaveLength(2);
  expect(window.location.search).toBe('');
  cleanup();
  window.history.replaceState(null, '', '/menu-files/?restaurant=missing');
  render(<MenuFilesPage />);
  expect(await screen.findByText(/No menu files match/)).toBeTruthy();
  expect(screen.queryByLabelText(/One dish per line/)).toBeNull();
});
