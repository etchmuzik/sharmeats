/** @vitest-environment node */
import { expect, it } from 'vitest';
import { type Seen, arrange, nameAndPrice, priceOnly, tooUnclear } from '@sharmeats/menu-read/arrange';
import { readingOrder } from '@sharmeats/menu-read/letters';
import { parseClasses } from '@sharmeats/menu-read/numbers';
import { arrangePdfPage, pdfHasText, pdfLines } from '@sharmeats/menu-read/pdf';
import { dotsAstray, settle } from '@sharmeats/menu-read/settle';

/** One printed line; `at` is its left edge, in a page 1000 wide. A tilt turns the whole page. */
const line = (text: string, at: number, y: number, wide: number, over: Partial<Seen> & { high?: number; tilt?: number } = {}): Seen => {
  const { high = 30, tilt = 0, ...rest } = over;
  const turn = (x: number, py: number) => ({ x: x * Math.cos(tilt) - py * Math.sin(tilt), y: x * Math.sin(tilt) + py * Math.cos(tilt) });
  return { text, sure: 1, quad: [turn(at, y), turn(at + wide, y), turn(at + wide, y + high), turn(at, y + high)], ...rest };
};
const price = (value: number | null, at: number, y: number, over = {}) => line(String(value ?? '?'), at, y, 60, { price: { value, sure: value !== null }, ...over });
const brief = async (seen: Seen[], look?: Parameters<typeof arrange>[1]) =>
  (await arrange(seen, look)).map(s => [s.name, ...s.dishes.map(d => `${d.name} ${d.prices.map(p => `${p.label}${p.value}${p.sure ? '' : '?'}`).join(' ')}`)]);

it('keeps two columns apart and puts dishes under their own heading, also when the page is tilted', async () => {
  for (const tilt of [0, 0.1, -0.1]) {
    const t = { tilt };
    expect(await brief([
      line('BLUE STAR', 300, 0, 400, { high: 80, ...t }),
      line('Burgers', 50, 150, 180, { high: 55, ...t }), line('Classic', 50, 220, 150, t), price(195, 380, 220, t), line('Beef, cheddar', 50, 255, 160, { high: 20, ...t }), line('Smoky', 50, 300, 120, t), price(235, 380, 300, t),
      line('Salads', 550, 150, 160, { high: 55, ...t }), line('Caesar', 550, 220, 140, t), price(145, 880, 220, t), line('Tuna', 550, 300, 100, t), price(160, 880, 300, t),
    ])).toEqual([['Burgers', 'Classic 195', 'Smoky 235'], ['Salads', 'Caesar 145', 'Tuna 160']]);
  }
});

it('reads Arabic menus with the price on the left, and both languages of one dish', async () => {
  expect(await brief([line('المشويات', 700, 0, 250, { high: 55 }), line('كفتة', 850, 80, 100), price(215, 50, 80), line('ريش ضاني', 780, 140, 170), price(460, 50, 140)]))
    .toEqual([['المشويات', 'كفتة 215', 'ريش ضاني 460']]);
  expect(await brief([
    line('Kofta', 50, 80, 100), price(215, 470, 80), line('كفتة', 850, 80, 100), line('Tea', 50, 140, 70), price(90, 470, 140), line('شاي', 880, 140, 70),
    line('Water', 50, 200, 100), price(80, 470, 200), line('مياه', 870, 200, 80),
  ])).toEqual([['', 'Kofta | كفتة 215', 'Tea | شاي 90', 'Water | مياه 80']]);
});

it('keeps centered names in one column', async () => {
  expect(await brief([line('Mains', 400, 0, 200, { high: 55 }), line('Tea', 470, 80, 60), price(40, 800, 80), line('Grilled chicken with rice', 300, 140, 400), price(160, 800, 140), line('Soup', 460, 200, 80), price(65, 800, 200)]))
    .toEqual([['Mains', 'Tea 40', 'Grilled chicken with rice 160', 'Soup 65']]);
});

it('gives each size its name and doubts sizes that do not add up', async () => {
  const head = [line('S', 500, 0, 20), line('M', 650, 0, 25), line('L', 800, 0, 20)];
  const row = (name: string, y: number, ...p: number[]) => [line(name, 50, y, 200), ...p.map((v, i) => price(v, 480 + i * 150, y))];
  expect(await brief([...head, ...row('Margherita', 60, 120, 160, 200), ...row('Pepperoni', 120, 150, 745, 245), ...row('Tuna', 180, 130, 170)]))
    .toEqual([['', 'Margherita S120 M160 L200', 'Pepperoni S150? M745? L245?', 'Tuna S130? M170?']]);
});

it('never fills in a price: it looks again, and otherwise leaves the gap', async () => {
  const seen = [line('Soup', 50, 0, 100), price(65, 800, 0), line('Hummus', 50, 60, 130), line('Bread', 50, 120, 110), price(null, 800, 120), line('Drinks', 50, 180, 120), line('Tea', 50, 240, 60), price(20, 800, 240)];
  expect(await brief(seen, async quad => (quad[0].y > 150 ? 'paper' : { value: 70 }))).toEqual([['', 'Soup 65', 'Hummus 70?', 'Bread null?'], ['Drinks', 'Tea 20']]);
  expect(await brief(seen, async quad => (quad[0].y > 150 ? 'paper' : 'ink'))).toEqual([['', 'Soup 65', 'Hummus null?', 'Bread null?'], ['Drinks', 'Tea 20']]);
});

it('keeps a dish whose name was not found, joins a split name, and doubts every price when slanted letters hide which line is which', async () => {
  const rows = ['Soup', 'Hummus', 'Bread', 'Salad'].flatMap((name, i) => [line(name, 50, i * 60, 150), price(50 + i * 5, 800, i * 60)]);
  expect(await brief([...rows, price(90, 800, 240)])).toEqual([['', 'Soup 50', 'Hummus 55', 'Bread 60', 'Salad 65', ' 90']]);
  expect(await brief([...rows, line('Mint', 50, 240, 70), line('tea', 130, 240, 50), price(20, 800, 240)])).toEqual([['', 'Soup 50', 'Hummus 55', 'Bread 60', 'Salad 65', 'Mint tea 20']]);
  const slanted = ['Soup', 'Hummus', 'Bread', 'Salad', 'Pasta'].flatMap((name, i) => {
    const y = i * 40;
    return [{ ...line(name, 50, y, 150), quad: [{ x: 50, y: y + 8 }, { x: 200, y: y - 8 }, { x: 200, y: y + 22 }, { x: 50, y: y + 38 }] as Seen['quad'] }, price(50 + i * 5, 900, y)];
  });
  // The list could have slipped by a line, so every price is for the owner to look at.
  expect((await arrange(slanted)).flatMap(s => s.dishes.flatMap(d => d.prices)).filter(p => p.sure)).toEqual([]);
});

it('never loses a section because none of its prices were seen', async () => {
  const two = ['Soup', 'Hummus', 'Bread', 'Salad'].flatMap((name, i) => [line(name, 50, i * 40, 120), price(50 + i * 5, 400, i * 40)]);
  const other = ['Drinks', 'Mint tea', 'Iced coffee', 'Water'].map((name, i) => line(name, 600, i * 40, 130));
  const seen = await arrange([...two, ...other], async () => 'ink');
  expect(seen.flatMap(s => s.dishes.map(d => [s.name, d.name, d.prices[0].value]))).toEqual([
    ['', 'Soup', 50], ['', 'Hummus', 55], ['', 'Bread', 60], ['', 'Salad', 65],
    ['Drinks', 'Mint tea', null], ['Drinks', 'Iced coffee', null], ['Drinks', 'Water', null],
  ]);
});

it('gives up on a page where most names are a guess', async () => {
  const page = (sure: number) => arrange(Array.from({ length: 10 }, (_, i) => [line(`Dish number${'abcdefghij'[i]}`, 50, i * 60, 150, { sure: i < 7 ? sure : 1 }), price(50, 800, i * 60)]).flat());
  expect(tooUnclear(await page(0.4))).toBe(true);
  expect(tooUnclear(await page(0.9))).toBe(false);
});

it('doubts a price that lost a zero, and drops phone numbers and notes', async () => {
  const dishes = [240, 24, 260, 255].flatMap((v, i) => [line(`Dish ${'abcd'[i]}`, 50, i * 60, 120), price(v, 800, i * 60)]);
  expect(await brief([...dishes, line('Delivery 0100 000 0000', 50, 260, 400), line('Prices include VAT', 50, 300, 300)]))
    .toEqual([['', 'Dish a 240', 'Dish b 24?', 'Dish c 260', 'Dish d 255']]);
  expect(await brief([line('Welcome', 50, 0, 200)])).toEqual([]);
});

it('takes prices out of text only when they are whole and plain', () => {
  expect([priceOnly('٢١٥ ج.م'), priceOnly('EGP 45.00'), priceOnly('45.50'), priceOnly('0'), priceOnly('12 pcs')])
    .toEqual([{ value: 215, sure: true }, { value: 45, sure: true }, { value: 45, sure: false }, null, null]);
  expect(nameAndPrice('Mint tea ........ 20')).toEqual({ name: 'Mint tea', price: { value: 20, sure: true } });
  expect(nameAndPrice('7Up')).toBeNull();
});

it('reads one number or none', () => {
  const read = (...classes: number[]) => { const { value, piasters } = parseClasses(classes, 1, true); return [value, piasters]; };
  expect(read(13, 15, 11)).toEqual([240, false]);
  expect(read(22, 13, 15, 11, 22)).toEqual([240, false]); // A currency and a dotted line around it.
  expect(read(13, 16, 21, 16, 11)).toEqual([25, true]);
  expect(read(13, 16, 21, 11, 11)).toEqual([25, false]);
  expect(read(11, 11, 11)).toEqual([null, false]); // Dots, not a price.
  expect(read(13, 22, 14)).toEqual([null, false]);
});

it('writes Arabic back in reading order and keeps numbers whole', () => {
  expect(readingOrder('ةتفك')).toBe('كفتة');
  expect(readingOrder('250 ةتفك')).toBe('كفتة 250');
  expect(readingOrder('Tea 20')).toBe('Tea 20');
});

it('repairs PDF Arabic from the picture without changing a letter', () => {
  expect(settle('محيش ورق عنب', 'محشي ورق عنب')).toEqual({ text: 'محشي ورق عنب', sure: true });
  expect(settle('كشر ي', 'كشري')).toEqual({ text: 'كشري', sure: true });
  expect(settle('سلطةبلدي', 'سلطة بلدي')).toEqual({ text: 'سلطة بلدي', sure: true });
  expect(settle('سلطة', 'مكرونة بالجبنة').sure).toBe(false);
  expect(settle('Burger', 'nonsense')).toEqual({ text: 'Burger', sure: true });
});

it('takes the dots from the picture when the PDF has them wrong all over', async () => {
  const pairs = [['فطايف', 'قطايف'], ['نلح الشام', 'بلح الشام'], ['مهلبية', 'مهلبية'], ['مياة كبيرة', 'مياه كبيرة'], ['سونيا', 'سوبيا'], ['شاي', 'شاى']].map(([pdf, picture]) => ({ pdf, picture }));
  expect(dotsAstray(pairs)).toBe(true);
  expect(dotsAstray(pairs.map(p => ({ pdf: p.picture, picture: p.picture })))).toBe(false);
  expect(pairs.map(p => settle(p.pdf, p.picture, true))).toEqual(['قطايف', 'بلح الشام', 'مهلبية', 'مياه كبيرة', 'سوبيا', 'شاي'].map(text => ({ text, sure: true })));
  expect(settle('فطايف', 'مانجو', true).sure).toBe(false);
});

it('arranges a text PDF by itself, and leaves a scanned or broken one to the picture reader', async () => {
  const run = (str: string, x: number, y: number, width: number) => ({ str, transform: [12, 0, 0, 12, x, y], width, height: 12 });
  const flip = (x: number, y: number): [number, number] => [x, 800 - y];
  const lines = pdfLines([run('Cla', 50, 700, 20), run('ssic', 70, 700, 22), run('195', 500, 700, 20), run('Smoky', 50, 670, 40), run('235', 500, 670, 20)], flip);
  expect(pdfHasText(lines)).toBe(true);
  expect((await arrangePdfPage(lines))![0].dishes.map(d => [d.name, d.prices[0].value, d.prices[0].sure])).toEqual([['Classic', 195, true], ['Smoky', 235, true]]);
  expect(pdfHasText(pdfLines([], flip))).toBe(false);
  expect(pdfHasText(pdfLines([run('□□□□ 12', 50, 700, 60)], flip))).toBe(false);
});
