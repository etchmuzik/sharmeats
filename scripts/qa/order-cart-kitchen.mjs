import assert from 'node:assert/strict';

export async function checkCartKitchen({ rpc, rows, one, fixture }) {
  const owner = 'offer_customer';
  const other = 'schedule_customer';
  const table = 'customer_carts';
  const fields = { select: 'user_id,restaurant_id,items,kitchen_notes,aggregate_allergens,version' };
  const args = { p_restaurant_id: fixture(1), p_items: [{ item_id: fixture(21), quantity: 2 }],
    p_kitchen_notes: 'صلصة منفصلة', p_expected_version: 0 };
  assert.deepEqual(await rows(owner, table, fields), []);
  try {
    await rpc(owner, 'upsert_my_cart_with_allergens', { ...args, p_aggregate_allergens: ['sesame', 'dairy', 'sesame'] }, true);
    const restored = await one(owner, table, fields);
    assert.equal(restored.version, 1);
    assert.equal(restored.kitchen_notes, args.p_kitchen_notes);
    assert.deepEqual(restored.aggregate_allergens.toSorted(), ['dairy', 'sesame']);
    assert.deepEqual(restored.items, args.p_items);
    assert.deepEqual(await rows(other, table, { ...fields, user_id: 'eq.' + restored.user_id }), []);
    await assert.rejects(rpc(owner, 'upsert_my_cart_with_allergens', { ...args, p_aggregate_allergens: [] }), /CART_VERSION_CONFLICT/);
    assert.deepEqual(await one(owner, table, fields), restored);
    await rpc(owner, 'upsert_my_cart', { ...args, p_expected_version: 1 });
    assert.equal((await one(owner, table, fields)).aggregate_allergens, null);
    await rpc(owner, 'upsert_my_cart_with_allergens', { ...args, p_expected_version: 2, p_aggregate_allergens: [] });
    const reviewed = await one(owner, table, fields);
    assert.equal(reviewed.version, 3);
    assert.deepEqual(reviewed.aggregate_allergens, []);
    return { recoveredVersion: 1, reviewedVersion: 3, confirmedAlertCount: 2, otherOwnerRows: 0, legacyRequiresReview: true };
  } finally {
    await rpc(owner, 'clear_my_cart', {});
  }
}
