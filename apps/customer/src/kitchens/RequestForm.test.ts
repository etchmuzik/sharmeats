import { expect, it, vi } from 'vitest';
import { RequestForm } from './RequestForm';

const ui = vi.hoisted(() => ({ state: [] as unknown[], cursor: 0 }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = ui.cursor++;
    if (index === ui.state.length) ui.state.push(initial);
    return [ui.state[index], (next: unknown) => { ui.state[index] = next; }];
  },
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
}));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
vi.mock('../store/session', () => ({ useSession: () => null }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({}) }));
vi.mock('../lib/analytics', () => ({ track: vi.fn() }));
vi.mock('../data', () => ({ db: {} }));
vi.mock('../data/kitchens', () => ({ kitchens: {}, cairoLocalToIso: vi.fn() }));
vi.mock('../data/kitchens/submit', () => ({ submitKitchenRequest: vi.fn() }));
vi.mock('./KitchenDateField', () => ({ KitchenDateField: 'Date' }));
vi.mock('./ChefTimePicker', () => ({ ChefTimePicker: 'Picker', useChefTimes: () => ({ selected: null }) }));
vi.mock('./Controls', () => ({
  Field: 'Field', Action: 'Action', KitchenText: 'KitchenText', useKitchenStyles: () => ({}),
}));
vi.mock('./copy', () => ({ useKitchenCopy: () => ({ locale: 'en', label: (key: string) => key }) }));

function render() {
  ui.cursor = 0;
  const form = RequestForm({
    provider: { id: 'chef', name: 'Chef', area: '', bio: '', offers_meals: false, offers_chef: true, status: 'approved' },
    onSent: vi.fn(), onClose: vi.fn(), refresh: vi.fn(),
  });
  const children = form.props.children;
  const fields = children.find((node: any) => Array.isArray(node?.props?.children)).props.children;
  return {
    hours: fields.find((node: any) => node?.props?.label === 'hours').props,
    picker: fields.some((node: any) => node?.type === 'Picker'),
    send: children.find((node: any) => node?.props?.label === 'sendChef').props,
  };
}

it('shows the hours error while sending is disabled and restores the picker when corrected', () => {
  expect(render().hours.error).toBeUndefined();
  for (const value of ['', '0', '25', '٩٩']) {
    render().hours.onChangeText(value);
    const { hours, send, picker } = render();
    expect(hours.error).toBe('hoursError');
    expect(send.disabled).toBe(true);
    expect(picker).toBe(false);
  }
  render().hours.onChangeText('٢٤');
  expect(render().hours.error).toBeUndefined();
  expect(render().picker).toBe(true);
});
