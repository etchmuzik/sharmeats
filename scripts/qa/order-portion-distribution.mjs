import assert from 'node:assert/strict';

const large = 'e2e10000-0000-4000-8000-000000000003';
const cheese = 'e2e10000-0000-4000-8000-000000000004';
const onion = 'e2e10000-0000-4000-8000-000000000005';

export function verifyPortionRequest(lines, specialInstructions) {
  assert.equal(lines.length, 2, 'Different customizations of one dish need separate cart lines');
  for (const mealCount of [1, 2]) {
    const line = lines.find(item => item.quantity === mealCount);
    assert.ok(line, 'Missing meal quantity ' + mealCount);
    const portions = mealCount === 1 ? 2 : 1;
    assert.equal(line.expected_item_name, 'Handoff meal');
    assert.equal(line.expected_base_price_egp, 100);
    const labels = { [large]: ['Size', 'Large'], [cheese]: ['Extras', 'Cheese'] };
    const prices = { [large]: 20, [cheese]: 15 * portions };
    if (mealCount === 2) {
      labels[onion] = ['Ingredients', 'Onion'];
      prices[onion] = 0;
    }
    assert.deepEqual(line.modifier_option_ids.toSorted(), Object.keys(labels).toSorted());
    assert.deepEqual(line.expected_modifier_labels, labels);
    assert.deepEqual(line.expected_modifier_prices, prices);
    assert.deepEqual(line.modifier_quantities ?? {}, portions === 1 ? {} : { [cheese]: 2 });
    assert.equal(line.notes ?? '', mealCount === 1 ? specialInstructions : '');
  }
}

export function verifyPortionReceipt(receipt, specialInstructions) {
  assert.equal(receipt.items.length, 2);
  for (const mealCount of [1, 2]) {
    const line = receipt.items.find(item => item.quantity === mealCount);
    assert.ok(line, 'Missing meal quantity ' + mealCount + ' on the receipt');
    const portions = mealCount === 1 ? 2 : 1;
    const extra = line.modifierChoices.find(choice => choice.optionId === cheese);
    assert.deepEqual(line.modifierChoices.map(choice => choice.optionId).toSorted(), mealCount === 1 ? [large, cheese] : [large, cheese, onion]);
    assert.equal(extra?.quantity ?? 1, portions);
    assert.equal(extra?.optionName, portions === 1 ? 'Cheese' : '2 × Cheese');
    assert.equal(extra?.unitPriceDeltaEgp ?? extra?.priceDeltaEgp, 15);
    assert.equal(extra.priceDeltaEgp, 15 * portions);
    assert.equal(line.notes ?? '', mealCount === 1 ? specialInstructions : '');
    assert.equal(line.lineTotalEgp, mealCount * (100 + 20 + 15 * portions));
  }
  assert.equal(receipt.subtotal_egp, 420);
  const fees = receipt.delivery_fee_egp + receipt.tax_egp + receipt.service_fee_egp + receipt.small_order_fee_egp;
  assert.equal(receipt.total_egp, 420 + fees + receipt.tip_egp - receipt.discount_egp);
}

export async function verifyPortionRows(rows, note, showPrices) {
  const doubleExtra = rows.filter({ hasText: '2 × Cheese' });
  const singleExtra = rows.filter({ hasText: 'Cheese' }).filter({ hasNotText: '2 × Cheese' });
  await Promise.all([doubleExtra.waitFor(), singleExtra.waitFor()]);
  assert.equal(await rows.count(), 2);
  const text = await Promise.all([doubleExtra.innerText(), singleExtra.innerText()]);
  const normalized = text.map(value => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))));
  assert.match(normalized[0], /1\s*×/);
  assert.match(normalized[1], /2\s*×/);
  assert.ok(text[0].includes(note) && !text[1].includes(note), 'Only the double-extra meal has special instructions');
  if (showPrices) {
    assert.match(normalized[0], /\b150\b/);
    assert.match(normalized[1], /\b270\b/);
  }
}
