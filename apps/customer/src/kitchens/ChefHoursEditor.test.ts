import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChefHoursEditor } from './ChefHoursEditor';

const ui = vi.hoisted(() => ({ state: [] as unknown[], cursor: 0, rpc: vi.fn(), session: vi.fn() }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const i = ui.cursor++;
    if (i === ui.state.length) ui.state.push(initial);
    return [ui.state[i], (next: unknown) => { ui.state[i] = next; }];
  },
  useRef: (current: unknown) => ({ current }),
  useMemo: (create: () => unknown) => create(),
}));
vi.mock('react-native', () => ({ ActivityIndicator: 'Spinner', View: 'View', Pressable: 'Pressable', Text: 'Text' }));
vi.mock('../components/Icon', () => ({ Icon: 'Icon' }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({}) }));
vi.mock('../i18n', () => ({ useT: () => (key: string) => key }));
vi.mock('./providerControls', () => ({ useProviderLanguage: () => ({ locale: 'en', word: (key: string) => key }) }));
vi.mock('./KitchenDateField', () => ({ KitchenDateField: 'Date' }));
vi.mock('./Controls', () => ({
  Action: 'Action', Field: 'Field', KitchenText: 'KitchenText', useKitchenStyles: () => ({ body: {}, error: {} }),
}));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('../data', () => ({ isBackendLive: true }));
vi.mock('../data/supabase/auth', () => ({ authRepoSupabase: { ensureSession: ui.session } }));
vi.mock('../data/supabase/client', () => ({ getSupabase: () => ({ rpc: ui.rpc }) }));

const schedule = { revision: 3, weekly: [[], [], [], [], [], [], []], overrides: [] };
function render() {
  ui.cursor = 0;
  const actions = new Map<string, () => Promise<void> | void>();
  const text: string[] = [];
  const fields = new Map<string, (value: string) => void>();
  function visit(node: any) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node === 'string') text.push(node);
    if (!node?.props) return;
    if (typeof node.type === 'function') return visit(node.type(node.props));
    const { label, onPress, disabled, children } = node.props;
    if (node.props.onChangeText) fields.set(label, node.props.onChangeText);
    if (onPress && !disabled) actions.set(label ?? node.props.accessibilityLabel ?? children[0].props.children, onPress);
    visit(children);
  }
  visit(ChefHoursEditor({ disabled: false }));
  return { actions, text, fields };
}

const press = (label: string) => render().actions.get(label)!();
beforeEach(() => {
  ui.state = [];
  ui.rpc.mockReset();
  ui.session.mockClear().mockResolvedValue({ userId: 'test-chef' });
});

describe('approved chef dashboard hours editor', () => {
  it('only edits a loaded schedule, preserves Sunday indexing and retries a failed save with its revision', async () => {
    ui.rpc.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: schedule })
      .mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ data: { ...schedule, revision: 4 } });
    await press('hoursTitle');
    expect(render().text).toContain('hoursLoadError');
    expect(render().actions.has('common.save')).toBe(false);
    await press('hoursTitle');
    await press('Saturday');
    await press('hoursAdd');
    await press('common.save');
    const payload = {
      p_revision: 3, p_overrides: [], p_weekly: [[], [], [], [], [], [], [{ start: 540, end: 1020 }]],
    };
    expect(ui.rpc).toHaveBeenLastCalledWith('kitchen_save_chef_hours', payload);
    await press('retry');
    expect(ui.rpc).toHaveBeenLastCalledWith('kitchen_save_chef_hours', payload);
    expect(render().text).toContain('hoursSaved');
    expect(ui.session).toHaveBeenCalledTimes(4);
  });

  it('requires explicit reload after a conflicting update, even if the first reload fails', async () => {
    ui.rpc.mockResolvedValueOnce({ data: schedule }).mockResolvedValueOnce({ error: { message: 'CHEF_HOURS_CHANGED' } })
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { ...schedule, revision: 9 } });
    await press('hoursTitle');
    await press('common.save');
    expect(render().text).toContain('hoursChanged');
    expect(render().actions.has('common.save')).toBe(false);
    await press('refresh');
    expect(render().text).toContain('hoursLoadError');
    expect(render().actions.has('common.save')).toBe(false);
    await press('refresh');
    expect(ui.rpc).toHaveBeenLastCalledWith('kitchen_chef_hours', {});
    expect(render().actions.has('common.save')).toBe(true);
  });

  it('saves days off and special hours separately from recurring hours', async () => {
    ui.rpc.mockResolvedValueOnce({ data: schedule }).mockResolvedValueOnce({ data: { ...schedule, revision: 4 } });
    await press('hoursTitle');
    await press('hoursAddDate');
    render().fields.get('date')!('2028-03-14');
    await press('hoursAddDate');
    render().fields.get('date')!('2028-03-15');
    await press('hoursAdd');
    render().fields.get('hoursStart')!('14:45');
    render().fields.get('hoursEnd')!('24:00');
    await press('common.save');
    expect(ui.rpc).toHaveBeenLastCalledWith('kitchen_save_chef_hours', {
      p_revision: 3, p_weekly: schedule.weekly, p_overrides: [
        { date: '2028-03-14', windows: [] }, { date: '2028-03-15', windows: [{ start: 885, end: 1440 }] },
      ],
    });
  });

  it('blocks a blank date locally, then lets the chef remove it or cancel without a write', async () => {
    ui.rpc.mockResolvedValueOnce({ data: schedule });
    await press('hoursTitle');
    await press('hoursAddDate');
    await press('common.save');
    expect(render().text).toContain('hoursInvalidDate');
    await press('hoursRemoveDate');
    expect(render().text).not.toContain('hoursInvalidDate');
    await press('common.cancel');
    expect(ui.rpc).toHaveBeenCalledTimes(1);
  });
});
