import { afterEach, expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ Platform: { OS: 'web' }, Alert: { alert: vi.fn() } }));
vi.mock('react-native', () => native);
import { confirmDriverAction } from './confirmDriverAction';

afterEach(() => { native.Platform.OS = 'web'; native.Alert.alert.mockReset(); vi.unstubAllGlobals(); });
it('shows the exact cash amount on web and requires a positive response', async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal('window', { confirm });
  const ask = () => confirmDriverAction('Collect cash', 'Collect EGP 330', 'Cancel', 'Collected');
  expect(await ask()).toBe(false);
  expect(await ask()).toBe(true);
  expect(confirm).toHaveBeenCalledWith('Collect cash\n\nCollect EGP 330');
  expect(native.Alert.alert).not.toHaveBeenCalled();
});
it('main actions can proceed only after explicit native confirmation', async () => {
  native.Platform.OS = 'ios';
  const ask = () => confirmDriverAction('استلام المبلغ', '٣٣٠ جنيه', 'إلغاء', 'تم الاستلام');
  const cancelled = ask();
  native.Alert.alert.mock.calls[0][3].onDismiss();
  expect(await cancelled).toBe(false);
  const accepted = ask();
  native.Alert.alert.mock.calls[1][2][1].onPress();
  expect(await accepted).toBe(true);
});
