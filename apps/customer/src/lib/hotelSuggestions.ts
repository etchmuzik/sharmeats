// Spelling shortcuts only. Never attach coordinates, coverage or a directory ID.
const names = [
  ['Four Seasons Resort Sharm El Sheikh', 'فور سيزونز فورسيزونز شرم الشيخ'],
  ['Sultan Gardens Resort', 'سلطان جاردنز حدائق السلطان'],
  ['DoubleTree by Hilton Sharm El Sheikh – Sharm Bay', 'double tree دبل تري هيلتون شرم الشيخ شارم باي'],
  ['Renaissance Sharm El Sheikh Golden View Beach Resort', 'رينيسانس رينسانس شرم الشيخ جولدن فيو'],
  ['Novotel Sharm El Sheikh', 'نوفوتيل شرم الشيخ'],
];
const normalize = (value: string) => value.toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f\u0640\u064b-\u065f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function hotelNameSuggestions(query: string): string[] {
  const words = normalize(query).split(/\s+/);
  return names.filter(([name, aliases]) => {
    const haystack = normalize(name + ' ' + aliases);
    return words.every(word => haystack.includes(word));
  }).map(([name]) => name);
}
