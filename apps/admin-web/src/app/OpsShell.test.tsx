// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OpsShell } from './OpsShell';

const profile = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'operator' } } } }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal2', nextLevel: 'aal2' } }) },
    },
    from: () => ({ select: () => ({ eq: () => ({ single: profile }) }) }),
  }),
}));

it('keeps the focused page and its draft when the authenticated navigation becomes available', async () => {
  const role = Promise.withResolvers<{ data: { role: string; display_name: string } }>();
  profile.mockReturnValue(role.promise);
  render(<OpsShell><input aria-label="Case reply" /></OpsShell>);
  const draft = screen.getByRole('textbox') as HTMLInputElement;
  draft.focus();
  draft.value = 'Reply in progress';
  expect(screen.queryByText('Skip to workspace')).toBeNull();
  await act(async () => role.resolve({ data: { role: 'admin', display_name: 'Assigned operator' } }));
  expect(screen.getByText('Skip to workspace')).toBeTruthy();
  expect(screen.getByRole('textbox')).toBe(draft);
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe('Reply in progress');
});
