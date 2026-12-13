import { beforeEach, expect, it } from 'vitest';
import { authRepo } from './auth';
import { ordersRepo, type CreateOrderInput } from './orders';
import { rewardsRepo, resetDemoRewards } from './rewards';
import { DEFAULT_ADDRESSES } from '../mock/user';
import { RESTAURANTS } from '../mock/restaurants';

beforeEach(resetDemoRewards);

it('keeps two issued codes separate, applies the same discount to quote and order, consumes only after success', async () => {
  const credit = await rewardsRepo.redeemCredit(40);
  const points = await rewardsRepo.redeem(100);
  expect(await rewardsRepo.listCodes()).toEqual([{ code: credit, valueEgp: 40 }, { code: points, valueEgp: 10 }]);
  expect(await ordersRepo.validatePromo(credit.toLowerCase(), 200)).toBe(40);
  expect(await ordersRepo.validatePromo(credit, 8)).toBe(8);
  const restaurant = RESTAURANTS[0];
  const address = DEFAULT_ADDRESSES[0];
  const quote = await ordersRepo.quoteCheckout(restaurant.id, address.id, 200, 0, credit);
  expect(quote.discountEgp).toBe(40);
  const input: CreateOrderInput = {
    restaurantId: restaurant.id, restaurantName: restaurant.name, address, payment: { kind: 'cash', label: 'Cash' },
    promoCode: credit, idempotencyKey: 'demo-rewards', deliveryFeeEgp: quote.deliveryFeeEgp, expectedTotalEgp: quote.totalEgp,
    items: [{ lineId: '1', itemId: '1', restaurantId: restaurant.id, name: 'Test', quantity: 1,
      modifierChoices: [], basePriceEgp: 200, image: '' }],
  };
  await expect(ordersRepo.create({ ...input, expectedTotalEgp: 1 })).rejects.toThrow('ORDER_PRICE_CHANGED');
  expect(await ordersRepo.validatePromo(credit, 200)).toBe(40);
  const order = await ordersRepo.create(input);
  expect(order.discountEgp).toBe(40);
  expect((await ordersRepo.create(input)).id).toBe(order.id);
  expect(await ordersRepo.validatePromo(credit, 200)).toBe(0);
  expect(await rewardsRepo.listCodes()).toEqual([{ code: points, valueEgp: 10 }]);
});

it('does not transfer issued demo codes across sign-outs or sign-ins', async () => {
  const old = await rewardsRepo.redeem(100);
  await authRepo.signOut();
  expect(await rewardsRepo.listCodes()).toEqual([]);
  const guest = await rewardsRepo.redeem(100);
  await authRepo.verifyOtp('demo', '000000');
  expect(await rewardsRepo.listCodes()).toEqual([]);
  await rewardsRepo.redeem(100);
  expect(await ordersRepo.validatePromo(old, 200)).toBe(0);
  expect(await ordersRepo.validatePromo(guest, 200)).toBe(0);
  expect(await ordersRepo.validatePromo('WELCOME10', 200)).toBe(20);
});
