// The order matches the four-column artwork. Match only the specified shop
// and exact title. Never infer ingredients, allergens or portion sizes.
const dishes = [
  ['Taco Brisket', 'dishes.tacoBrisket'],
  ['Taco Shrimp', 'dishes.tacoShrimp'],
  ['Burrito Chicken', 'dishes.burritoChicken'],
  ['Burrito Vegetarian', 'dishes.burritoVeg'],
  ['Quesadilla Chicken', 'dishes.quesadillaChicken'],
  ['Home-cut Fries', 'dishes.homeFries'],
  ['Sweet Potato Fries', 'dishes.sweetFries'],
  ['Onion Rings', 'dishes.onionRings'],
  ['Sirloin', 'dishes.sirloin'],
  ['Milkshake', 'dishes.milkshake'],
];

export function dishIllustration(slug?: string, title?: string) {
  if (slug !== 'tejano-s-grill-house' || !title) return;
  const index = dishes.findIndex(([name]) => name === title);
  if (index >= 0) return { index, label: dishes[index][1] };
}

export function dishCaption(t: (key: string) => string, slug: string | undefined, title: string) {
  const dish = dishIllustration(slug, title);
  return dish ? t(dish.label) : '';
}
