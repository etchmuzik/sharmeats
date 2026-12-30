import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KitchenProvider, MealBatch } from '../data/kitchens';
import { ProviderBatchForm } from './ProviderBatchForm';
import { RequestForm } from './RequestForm';

// Keep the real forms, validation and RPC adapters. Only the native controls,
// identity and transport are stand-ins. Hook values persist between renders.
const ui = vi.hoisted(() => ({
  state: [] as unknown[], cursor: 0, rpc: vi.fn(), sent: vi.fn(),
  pending: new Map<string, string>(), uuid: vi.fn(() => 'request-id'),
  identity: { isSignedIn: true, phone: undefined as string | null | undefined },
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const i = ui.cursor++;
    if (i === ui.state.length) ui.state.push(initial);
    return [ui.state[i], (next: unknown) => {
      ui.state[i] = typeof next === 'function' ? next(ui.state[i]) : next;
    }];
  },
  useRef: (current: unknown) => ui.state[ui.cursor++] ??= { current },
  useCallback: (callback: unknown) => callback,
}));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
vi.mock('../lib/analytics', () => ({ track: vi.fn() }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => ui.pending.get(key) ?? null,
  setItem: async (key: string, value: string) => { ui.pending.set(key, value); },
  removeItem: async (key: string) => { ui.pending.delete(key); },
} }));
vi.mock('../components/PrimaryButton', () => ({ PrimaryButton: 'Button' }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({}) }));
vi.mock('../store/session', () => ({ useSession: (pick: (s: typeof ui.identity) => unknown) => pick(ui.identity) }));
vi.mock('./copy', () => ({ useKitchenCopy: () => ({ locale: 'en', label: (key: string) => key }) }));
vi.mock('./providerControls', () => ({ useProviderLanguage: () => ({ word: (key: string) => key }) }));
vi.mock('./KitchenDateField', () => ({ KitchenDateField: 'Date' }));
vi.mock('./ChefTimePicker', () => ({
  ChefTimePicker: 'Time',
  useChefTimes: () => ({ selected: '2028-01-02T12:00:00.000Z' }),
}));
vi.mock('./Controls', () => ({
  Action: 'Button', Field: 'Field', KitchenText: 'Text', useKitchenStyles: () => ({}),
}));
vi.mock('expo-crypto', () => ({
  randomUUID: ui.uuid, CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (algorithm: string, value: string) => createHash(algorithm).update(value).digest('hex'),
}));
vi.mock('../data', () => ({ isBackendLive: true, db: { auth: { ensureSession: async () => ({ userId: 'owner' }) } } }));
vi.mock('../data/supabase/auth', () => ({ authRepoSupabase: { ensureSession: async () => ({ userId: 'owner' }) } }));
vi.mock('../data/supabase/client', () => ({ getSupabase: () => ({ rpc: ui.rpc }) }));

const provider: KitchenProvider = {
  id: 'cook', name: 'Kitchen', area: 'Sharm', bio: '', offers_meals: true, offers_chef: true, status: 'approved',
};
const meal: MealBatch = {
  id: 'soup', provider_id: provider.id, title: 'Soup', description: '', allergens: 'Milk', price_egp: 50,
  portions_left: 8, max_per_customer: 4, customer_remaining: 2, closed: false,
  cutoff_at: '2028-01-02T08:00:00.000Z', ready_at: '2028-01-02T10:00:00.000Z',
};

function form(component: () => unknown) {
  function render() {
    ui.cursor = 0;
    const fields = new Map<string, { value: string; change: (v: string) => void }>();
    const buttons = new Map<string, () => void | Promise<void>>();
    const text: string[] = [];
    function visit(node: any) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node === 'string') text.push(node);
      if (!node?.props) return;
      const { label, value, onChangeText, onChange, onPress, disabled, children } = node.props;
      if (onChangeText) fields.set(label, { value, change: onChangeText });
      if (node.type === 'Time') fields.set('time', { value, change: onChange });
      if (onPress && !disabled) buttons.set(label, onPress);
      visit(children);
    }
    visit(component());
    return { fields, buttons, text };
  }
  return {
    fill: (values: Record<string, string>) => {
      for (const [key, value] of Object.entries(values)) render().fields.get(key)!.change(value);
    },
    value: (key: string) => render().fields.get(key)!.value,
    press: (key: string) => render().buttons.get(key)!(),
    text: () => render().text,
  };
}

function customer(batch?: MealBatch) {
  return form(() => RequestForm({
    provider, batch, onSent: ui.sent, onClose: vi.fn(), refresh: vi.fn(),
  }));
}

beforeEach(() => {
  ui.state = [];
  ui.identity = { isSignedIn: true, phone: '01001234567' };
  ui.pending.clear();
  ui.uuid.mockReset().mockReturnValue('request-id');
  ui.rpc.mockReset().mockImplementation(async (_name, data) => ({ data: data?.p_data?.request_id ?? 'accepted' }));
  ui.sent.mockReset();
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2028-01-01T00:00Z'));
});
afterEach(() => { vi.restoreAllMocks(); });

describe('kitchen requests', () => {
  it('uses the remaining customer allowance and submits the edited callback number', async () => {
    const request = customer(meal);
    expect(request.value('contactPhone')).toBe('+201001234567');
    request.fill({ location: ' Lobby ', quantity: '٣', contactPhone: '٠٠٤٤ ٧٧٠٠ ٩٠٠١٢٣' });
    request.press('sendMeal');
    expect(request.text()).toContain('limitError');
    expect(ui.rpc).not.toHaveBeenCalled();
    request.fill({ quantity: '٢' });
    request.press('sendMeal');
    await vi.waitFor(() => expect(ui.sent).toHaveBeenCalledOnce(), { interval: 1 });
    expect(ui.rpc).toHaveBeenCalledWith('kitchen_request_meal', { p_data: {
      request_id: 'request-id', batch_id: 'soup', quantity: 2,
      location: 'Lobby', details: '', contact_phone: '+447700900123',
    } });
  });

  it.each([
    { isSignedIn: true, phone: undefined },
    { isSignedIn: true, phone: null },
    { isSignedIn: true, phone: 'guest' },
    { isSignedIn: false, phone: '+447700900123' },
  ])('requires an explicit callback for a missing or unusable session phone ($phone)', async identity => {
    ui.identity = identity;
    const request = customer();
    expect(request.value('contactPhone')).toBe('');
    request.fill({ chefLocation: 'Villa', date: '2028-01-02', hours: '2', time: '14:00', guests: '6' });
    request.press('sendChef');
    expect(request.text()).toContain('phoneError');
    expect(ui.rpc).not.toHaveBeenCalled();
    request.fill({ contactPhone: '٠١٠٠١٢٣٤٥٦٧' });
    request.press('sendChef');
    await vi.waitFor(() => expect(ui.sent).toHaveBeenCalledOnce(), { interval: 1 });
    expect(ui.rpc).toHaveBeenCalledWith('kitchen_request_chef', { p_data: {
      request_id: 'request-id', provider_id: 'cook', service_at: '2028-01-02T12:00:00.000Z',
      hours: 2, guests: 6, location: 'Villa', details: '', contact_phone: '+201001234567',
    } });
  });

  it('refuses a legacy catalog row missing the customer allowance', () => {
    const { customer_remaining: _missing, ...legacy } = meal;
    const request = customer(legacy as MealBatch);
    request.fill({ location: 'Lobby' });
    request.press('sendMeal');
    expect(request.text()).toContain('limitError');
    expect(ui.rpc).not.toHaveBeenCalled();
  });
});

describe('publishing a meal batch', () => {
  it('submits the chosen cap and catches an oversized cap after a batch shrinks', async () => {
    ui.uuid.mockReturnValue('publish-id');
    const batch = form(() => ProviderBatchForm({
      busy: false, perform: async (operation, done) => { await operation(); done?.(); },
    }));
    batch.fill({
      dish: 'Soup', allergens: 'Milk', price: '50', qty: '8',
      'cutoff · date': '2028-01-02', 'cutoff · time': '10:00',
      'ready · date': '2028-01-02', 'ready · time': '12:00',
    });
    expect(batch.value('customerLimit')).toBe('4');
    batch.fill({ customerLimit: '5', qty: '3' });
    await batch.press('publish');
    expect(batch.text()).toContain('limitError');
    expect(ui.rpc).not.toHaveBeenCalled();
    batch.fill({ customerLimit: '٢' });
    await batch.press('publish');
    expect(ui.rpc).toHaveBeenCalledWith('kitchen_publish_batch', { p_data: {
      request_id: 'publish-id', title: 'Soup', description: '', allergens: 'Milk', price_egp: 50,
      portions: 3, max_per_customer: 2, cutoff_at: meal.cutoff_at, ready_at: meal.ready_at,
    } });
    expect(batch.value('customerLimit')).toBe('4');
  });
});
