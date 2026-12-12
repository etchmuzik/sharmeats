import { expect, it } from 'vitest';
import { resolveBrands } from './brands';

it('skips pending applications and preserves the role and intake state for each restaurant', () => {
  const membership = (id: string, role: string, status: string, open: boolean) => ({
    restaurant_id: id, staff_role: role,
    restaurants: { name: id, is_open: open, onboarding_status: status, onboarding_rejection_reason: null },
  });
  const { brands } = resolveBrands([
    membership('pending', 'owner', 'submitted', false), membership('one', 'owner', 'approved', true),
    membership('two', 'staff', 'live', false), membership('rejected', 'manager', 'rejected', false),
  ]);
  expect(brands).toEqual([
    { restaurantId:'one', restaurantName:'one', staffRole:'owner', isOpen:true },
    { restaurantId:'two', restaurantName:'two', staffRole:'staff', isOpen:false },
  ]);
});
