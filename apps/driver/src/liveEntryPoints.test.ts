import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('does not expose a sample shift from any rider entry point', () => {
  const app = new URL('../app/', import.meta.url);
  expect(existsSync(new URL('demo.tsx', app))).toBe(false);
  for (const route of ['signin.tsx', 'home.tsx', '_layout.tsx']) {
    const source = readFileSync(new URL(route, app), 'utf8');
    expect(source).not.toMatch(/DemoShiftLink|demoShift|name="demo"|['"]\/demo['"]/);
  }
});

it('keeps the review shift behind sign-in and all dispatch routes behind live access', () => {
  const home = readFileSync(new URL('../app/home.tsx', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../app/_layout.tsx', import.meta.url), 'utf8');
  expect(home).toMatch(/if \(!session\) return null;[\s\S]*if \(isReviewAccount\(session.user\)\) \{[\s\S]*EXPO_PUBLIC_RIDER_PRIVATE_BUILD === '1'\) return <PrivateReviewBlocked[\s\S]*return <ReviewShift[\s\S]*return <LiveHome/);
  expect(layout).toContain('const profileId = liveDriverProfileId(session?.user)');
  const restricted = layout.split('<Stack.Protected guard={Boolean(profileId)}>')[1]?.split('</Stack.Protected>')[0];
  for (const route of ['job/[id]', 'job/[id]/chat', 'history', 'tier', 'kyc']) {
    expect(restricted).toContain('name="' + route + '"');
  }
  const review = readFileSync(new URL('components/ReviewShift.tsx', import.meta.url), 'utf8');
  expect(review).not.toMatch(/supabase|expo-router|expo-location|expo-notifications|\.\.\/(jobs|location|push|messages|pendingProofs)|fetch\(/);
  expect(review).toContain('await onSignOut()');
});
