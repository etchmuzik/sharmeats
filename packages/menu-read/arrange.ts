import { isArabic, westernDigits } from './letters';
import type { Point, Quad } from './picture';

/**
 * Turns lines of text with their places into sections, dishes and prices.
 * It never fills a gap: a dish without a readable price keeps `value: null`,
 * and anything it is not sure of says so.
 */
export interface Seen {
  text: string;
  /** 0 to 1, from the reading model. 1 for text that came out of a PDF. */
  sure: number;
  quad: Quad;
  /** Set when the line is a price and nothing else; null when it could not be read. */
  price?: { value: number | null; sure: boolean };
}
export interface ReadPrice { label: string; value: number | null; sure: boolean }
export interface ReadDish {
  name: string; description: string; nameSure: boolean; prices: ReadPrice[];
  /** Where the dish and its prices stand on the page, to show the owner next to what was read. */
  area: { left: number; top: number; right: number; bottom: number };
}
export interface ReadSection { name: string; dishes: ReadDish[] }
/** Looks again at one place where a price should be: the price, some other ink, or only paper. */
export type Look = (quad: Quad) => Promise<{ value: number } | 'ink' | 'paper'>;

const NAME_SURE = 0.6;

interface Place extends Seen { left: number; right: number; mid: number; high: number }

const median = (list: readonly number[]) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

/** Straightens a tilted photo: lines get steeper or flatter down the page, so the tilt is a line too. */
class Flat {
  private a = 0; private b = 0; private spread = 1; private readonly x: number; private readonly y: number;
  constructor(quads: readonly Quad[]) {
    const points = quads.flat();
    this.x = median(points.map(p => p.x));
    this.y = median(points.map(p => p.y));
    const wide = quads.map(([tl, tr, br, bl]) => ({
      w: tr.x - tl.x, h: Math.hypot(bl.x - tl.x, bl.y - tl.y), y: (tl.y + br.y) / 2 - this.y, s: ((tr.y - tl.y) / Math.max(1, tr.x - tl.x) + (br.y - bl.y) / Math.max(1, br.x - bl.x)) / 2,
    })).filter(q => q.w > 2.5 * q.h);
    if (!wide.length) return;
    const middle = median(wide.map(q => q.s));
    const near = wide.filter(q => Math.abs(q.s - middle) < 0.08);
    let sw = 0, sy = 0, ss = 0, syy = 0, sys = 0;
    for (const q of near) { sw += q.w; sy += q.w * q.y; ss += q.w * q.s; syy += q.w * q.y * q.y; sys += q.w * q.y * q.s; }
    const spread = syy - (sy * sy) / sw;
    this.b = near.length > 5 && spread > 1 ? (sys - (sy * ss) / sw) / spread : 0;
    if (Math.abs(this.b) > 2e-4) this.b = Math.sign(this.b) * 2e-4;
    this.a = ss / sw - (this.b * sy) / sw;
    this.spread = near.length > 5 ? median(near.map(q => Math.abs(q.s - this.a - this.b * q.y))) : 1;
  }
  /**
   * Slanted letters tilt their boxes, so prices and names that share a line get
   * the last word on the tilt. In an even list the next line fits as well: the
   * tilt may move by less than a line, and when two fit alike this says false.
   */
  settle(prices: readonly Quad[], names: readonly Quad[]): boolean {
    if (prices.length < 4 || names.length < 4) return true;
    const middle = (q: Quad): Point => ({ x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 });
    const p = prices.map(middle), n = names.map(middle), high = median(prices.map(q => Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y)));
    const first = this.a, rows = n.map(q => this.to(q)).sort((u, v) => u.y - v.y);
    const pitch = median(rows.slice(1).map((r, i) => r.y - rows[i].y).filter(d => d > 0.7 * high)) || 2 * high;
    const across = median(p.map(q => { const at = this.to(q); return Math.abs(at.x - rows.reduce((u, v) => (Math.abs(v.y - at.y) < Math.abs(u.y - at.y) ? v : u)).x); }));
    const line = pitch / Math.max(across, 2 * high); // One line down, as a tilt.
    const fits = Array.from({ length: 31 }, (_, i) => {
      const move = ((i - 15) / 20) * line;
      this.a = first + move;
      const py = p.map(q => this.to(q).y), ny = n.map(q => this.to(q).y);
      const off = (from: number[], to: number[]) => from.reduce((sum, y) => sum + Math.min(high, ...to.map(v => Math.abs(v - y))), 0) / (from.length * high);
      return { move: move / line, cost: off(py, ny) + off(ny, py) };
    });
    const near = fits.filter(f => Math.abs(f.move) <= 0.6);
    const best = near.reduce((u, v) => (v.cost + 0.3 * Math.abs(v.move) < u.cost + 0.3 * Math.abs(u.move) ? v : u));
    this.a = first + best.move * line;
    // Plain letters all tilt alike, and then a line off is out of the question.
    if (this.spread < 0.15 * line && Math.abs(best.move) < 0.3) return true;
    return !fits.some(f => Math.abs(f.move - best.move) >= 0.5 && f.cost < best.cost + 0.15);
  }
  to(p: Point): Point {
    const dx = p.x - this.x, dy = p.y - this.y;
    const y = (dy - this.a * dx) / (1 + this.b * dx);
    return { x: dx + this.a * dy, y };
  }
  from(p: Point): Point {
    // Undo x first with the tilt at the middle; the leftover is under a pixel or two.
    let dy = p.y, dx = p.x;
    for (let i = 0; i < 4; i++) { dx = p.x - this.a * dy; dy = p.y * (1 + this.b * dx) + this.a * dx; }
    return { x: dx + this.x, y: dy + this.y };
  }
}

const CURRENCY = '(?:EGP|L\\.?\\s?E\\.?|£|ج\\s?\\.?\\s?م?\\.?|جنيه|جم)';
const NUMBER = '(\\d{1,5})(?:\\s?[.,٫]\\s?(\\d{1,2}))?(?:\\s?\\/-?)?';
const ONLY_PRICE = new RegExp(`^${CURRENCY}?\\s*${NUMBER}\\s*${CURRENCY}?$`, 'i');
const ENDS_PRICE = new RegExp(`^(.*?[^\\d\\s.])[\\s.…·_-]+${CURRENCY}?\\s*${NUMBER}\\s*${CURRENCY}?$`, 'i');

function pounds(whole: string, part: string | undefined): { value: number; sure: boolean } | null {
  const value = Number(whole);
  return value > 0 ? { value, sure: !Number(part ?? 0) } : null;
}
export function priceOnly(text: string): { value: number; sure: boolean } | null {
  const m = westernDigits(text.trim()).match(ONLY_PRICE);
  return m ? pounds(m[1], m[2]) : null;
}
/** "Tea ...... 20" on one line. */
export function nameAndPrice(text: string): { name: string; price: { value: number; sure: boolean } } | null {
  const m = westernDigits(text.trim()).match(ENDS_PRICE);
  const price = m && pounds(m[2], m[3]);
  const name = m ? tidy(m[1]) : '';
  return price && letters(name) > 1 ? { name, price } : null;
}

const letters = (text: string) => (text.match(/\p{L}/gu) ?? []).length;
const tidy = (text: string) => text.replace(/[.…·•_]{2,}/g, ' ').replace(/^[\s.,:;·•*|_-]+|[\s.,;·•*|_-]+$/g, '').replace(/\s+/g, ' ').trim();
/** A phone number, an address or a note about tax is not a dish. */
const notMenu = (text: string) => /\d[\d\s-]{6,}|www\.|https?:|\.com|@|ضريبة|شاملة|توصيل|delivery|vat\b/i.test(westernDigits(text));
export const SIZE = /^(?:x?s|m|x{0,3}l|small|medium|large|regular|single|double|triple|half|full|quarter|kilo|kg|صغير|وسط|كبير|ربع|نصف|نص|كيلو|سنجل|دبل|عادي|جامبو|كامل|فردي|عائلي)$/i;

export async function arrange(seen: readonly Seen[], look?: Look): Promise<ReadSection[]> {
  if (!seen.length) return [];
  const flat = new Flat(seen.map(s => s.quad));
  const settled = flat.settle(seen.filter(s => s.price).map(s => s.quad), seen.filter(s => !s.price && letters(s.text) > 1).map(s => s.quad));
  const places: Place[] = seen.map(s => {
    const [tl, tr, br, bl] = s.quad.map(p => flat.to(p));
    return { ...s, left: Math.min(tl.x, bl.x), right: Math.max(tr.x, br.x), mid: (tl.y + tr.y + br.y + bl.y) / 4, high: (bl.y - tl.y + br.y - tr.y) / 2 };
  });

  const prices: Place[] = [], texts: Place[] = [], joined: { place: Place; name: string; price: { value: number; sure: boolean } }[] = [];
  for (const place of places) {
    const both = place.price ? null : nameAndPrice(place.text);
    if (place.price) prices.push(place);
    else if (both) { joined.push({ place, ...both }); texts.push(place); }
    else if ((letters(place.text) > 1 || SIZE.test(place.text.trim())) && !notMenu(place.text)) texts.push(place);
  }
  if (!prices.some(p => p.price!.value !== null) && !joined.length) return [];

  // One name found as two boxes on the same line.
  for (let i = 0; i < texts.length; i++) {
    const a = texts[i];
    if (joined.some(j => j.place === a) || SIZE.test(a.text.trim())) continue;
    const b = texts.find(t => t !== a && !joined.some(j => j.place === t) && !SIZE.test(t.text.trim()) && isArabic(t.text) === isArabic(a.text)
      && Math.abs(t.mid - a.mid) < 0.3 * a.high && Math.max(t.high, a.high) < 1.5 * Math.min(t.high, a.high)
      && t.left >= a.right - 0.3 * a.high && t.left - a.right < 0.8 * a.high);
    if (!b) continue;
    texts[i] = { ...a, text: isArabic(a.text) ? `${b.text} ${a.text}` : `${a.text} ${b.text}`, sure: Math.min(a.sure, b.sure), quad: [a.quad[0], b.quad[1], b.quad[2], a.quad[3]], right: b.right, mid: (a.mid + b.mid) / 2, high: Math.max(a.high, b.high) };
    texts.splice(texts.indexOf(b), 1);
    i = -1;
  }

  // Which side of the price is its dish on? The outermost prices tell.
  const row = (price: Place, text: Place) => Math.abs(price.mid - text.mid) < 0.55 * Math.max(price.high, Math.min(text.high, 1.4 * price.high));
  const slack = (price: Place) => price.high * 0.6;
  const onLeft = (price: Place) => texts.filter(t => !SIZE.test(t.text.trim()) && t.right <= price.left + slack(price) && row(price, t));
  const onRight = (price: Place) => texts.filter(t => !SIZE.test(t.text.trim()) && t.left >= price.right - slack(price) && row(price, t));
  let left = 0, right = 0;
  for (const price of prices) {
    const l = onLeft(price).length > 0, r = onRight(price).length > 0;
    if (l && !r) left++; if (r && !l) right++;
  }
  const arabic = texts.filter(t => isArabic(t.text)).length > texts.length / 2;
  const both = prices.length > 2 && left + right < prices.length * 0.25; // Prices in the middle, a language on each side.
  const nameOnRight = left === right ? arabic : right > left;

  interface Row { paper?: boolean; ink?: boolean; name: Place; other?: Place; prices: Place[]; joined?: { name: string; price: { value: number; sure: boolean } } }
  const rows = new Map<Place, Row>();
  for (const j of joined) rows.set(j.place, { name: j.place, prices: [], joined: j });
  const nearest = (price: Place, options: Place[], toRight: boolean) => {
    const gap = (t: Place) => (toRight ? t.left - price.right : price.left - t.right);
    const first = options.sort((a, b) => gap(a) - gap(b))[0];
    if (!first) return undefined;
    // Two lines of one column can both be close: the better aligned one wins.
    return options.filter(t => t.left < first.right && t.right > first.left)
      .sort((a, b) => Math.abs(a.mid - price.mid) - Math.abs(b.mid - price.mid))[0];
  };
  const loose: Place[] = [];
  for (const price of prices) {
    const main = nearest(price, nameOnRight ? onRight(price) : onLeft(price), nameOnRight);
    if (!main) { loose.push(price); continue; }
    const found = rows.get(main) ?? { name: main, prices: [] };
    found.prices.push(price);
    if (both) {
      const other = nearest(price, nameOnRight ? onLeft(price) : onRight(price), !nameOnRight);
      if (other && isArabic(other.text) !== isArabic(main.text)) found.other = other;
    }
    rows.set(main, found);
  }

  // Two prices on top of each other cannot both be this dish's: keep the closer one.
  for (const r of rows.values()) {
    r.prices.sort((a, b) => a.left - b.left);
    r.prices = r.prices.filter(p => !r.prices.some(q => q !== p && Math.min(q.right, p.right) - Math.max(q.left, p.left) > 0.4 * Math.min(q.right - q.left, p.right - p.left)
      && Math.abs(q.mid - r.name.mid) < Math.abs(p.mid - r.name.mid)));
  }

  // A price in the price column with no name beside it: a dish whose name was not
  // found. It keeps its place with an empty name for the owner to fill in.
  const priced = [...rows.values()].filter(r => r.prices.length === 1 && !r.joined);
  const side = (t: { left: number; right: number }, near: boolean) => (nameOnRight === near ? t.left : t.right);
  for (const price of loose) {
    if (price.price!.value === null) continue;
    const close = priced.filter(r => Math.abs(side(r.prices[0], true) - side(price, true)) < 1.5 * price.high)
      .sort((a, b) => Math.abs(a.prices[0].mid - price.mid) - Math.abs(b.prices[0].mid - price.mid)).slice(0, 4);
    if (close.length < 2) continue;
    const far = median(close.map(r => side(r.name, false))), tall = median(close.map(r => r.name.high)), mid = price.mid - median(close.map(r => r.prices[0].mid - r.name.mid));
    const near = median(close.map(r => side(r.name, true)));
    const [l, rr] = far < near ? [far, near] : [near, far];
    // Fancy letters reach far above or below their line, so look a little further first.
    const astray = texts.filter(t => !rows.has(t) && !SIZE.test(t.text.trim()) && t.left < rr && t.right > l && Math.abs(t.mid - mid) < 0.8 * Math.max(t.high, price.high))
      .sort((a, b) => Math.abs(a.mid - mid) - Math.abs(b.mid - mid))[0];
    if (astray) { rows.set(astray, { name: astray, prices: [price] }); continue; }
    const corner = (x: number, y: number) => flat.from({ x, y });
    const quad: Quad = [corner(l, mid - tall / 2), corner(rr, mid - tall / 2), corner(rr, mid + tall / 2), corner(l, mid + tall / 2)];
    const name: Place = { text: '', sure: 0, quad, left: l, right: rr, mid, high: tall };
    rows.set(name, { name, prices: [price] });
  }

  const high = median([...rows.keys()].map(t => t.high));
  const edge = (t: Place) => (nameOnRight ? t.right : t.left);
  const used = new Set<Place>([...rows.values()].flatMap(r => (r.other ? [r.name, r.other] : [r.name])));
  const rest = texts.filter(t => !used.has(t)).sort((a, b) => a.mid - b.mid);
  const stepNow = () => {
    const mids = [...rows.keys()];
    return median(mids.map(t => Math.min(...mids.filter(o => o !== t && Math.abs(edge(o) - edge(t)) < 2 * high && o.mid > t.mid).map(o => o.mid - t.mid))).filter(Number.isFinite)) || 2 * high;
  };
  let step = stepNow();

  const descriptions = new Map<Place, string[]>();
  const headings: { place: Place; name: string }[] = [];
  const sizes: Place[] = [];
  const bare: Row[] = [];
  for (const t of rest) {
    const text = tidy(t.text);
    if (SIZE.test(text)) { sizes.push(t); continue; }
    const above = [...rows.keys()].filter(d => Math.abs(edge(d) - edge(t)) < 1.5 * high && t.mid > d.mid && t.mid - d.mid < 2.6 * high).sort((a, b) => b.mid - a.mid)[0];
    if (above && t.high < 0.88 * above.high) { descriptions.set(above, [...(descriptions.get(above) ?? []), text]); continue; }
    if (t.high > (look ? 1.7 : 1.18) * high || /[:：]$/.test(t.text.trim())) { headings.push({ place: t, name: text.replace(/\s*[:：]$/, '') }); continue; }
    const friends = [...rows.keys()].filter(d => Math.abs(edge(d) - edge(t)) < 1.5 * high && (look ? t.high < 1.3 * high : Math.abs(d.mid - t.mid) < 2.5 * step));
    if (friends.length) bare.push({ name: t, prices: [] });
    else headings.push({ place: t, name: text });
  }

  // A line with S, M and L beside it is the heading of a table.
  const named = (t: Place) => sizes.some(s => Math.abs(s.mid - t.mid) < 0.8 * t.high);

  // A price that was not seen is looked for where its neighbours have theirs.
  if (look) {
    const full = [...rows.values()].filter(r => r.prices.length);
    const most = Math.max(0, ...full.map(r => r.prices.length));
    for (const r of [...rows.values(), ...bare]) {
      if (r.joined || (!r.prices.length && named(r.name))) continue;
      const close = full.filter(f => f !== r && f.prices.length === most && Math.abs(edge(f.name) - edge(r.name)) < 3 * high)
        .sort((a, b) => Math.abs(a.name.mid - r.name.mid) - Math.abs(b.name.mid - r.name.mid)).slice(0, 4);
      if (!close.length || r.prices.length >= most) continue;
      for (let i = 0; i < most; i++) {
        const shift = median(close.map(f => (nameOnRight ? f.prices[i].left : f.prices[i].right) - edge(f.name)));
        const w = Math.max(...close.map(f => f.prices[i].right - f.prices[i].left));
        const drop = median(close.map(f => f.prices[i].mid - f.name.mid));
        const h = median(close.map(f => f.prices[i].high));
        const x = edge(r.name) + shift, y = r.name.mid + drop;
        const [l, rr] = nameOnRight ? [x - 0.15 * w, x + 1.2 * w] : [x - 1.2 * w, x + 0.15 * w];
        if (r.prices.some(p => p.left < rr && p.right > l)) continue;
        const corner = (px: number, py: number) => flat.from({ x: px, y: py });
        const quad: Quad = [corner(l, y - h / 2), corner(rr, y - h / 2), corner(rr, y + h / 2), corner(l, y + h / 2)];
        const there = await look(quad);
        if (typeof there === 'object') r.prices.push({ text: String(there.value), sure: 0, quad, price: { value: there.value, sure: false }, left: l, right: rr, mid: y, high: h });
        else if (there === 'paper') r.paper = true;
        else r.ink = true;
      }
      r.prices.sort((a, b) => a.left - b.left);
    }
  }
  const lowest = Math.max(...[...rows.keys()].map(t => t.mid));
  const priceless = bare.filter(r => {
    // On a bent photo the look can land on the price of the dish just above.
    if (r.prices.length && r.prices.every(p => prices.some(q => q.price!.value === p.price!.value && q.mid < p.mid && p.mid - q.mid < 0.7 * step && q.left < p.right && q.right > p.left))) {
      r.prices = [];
      r.paper = true;
    }
    if (!r.prices.length && (r.paper || named(r.name))) return true;
    if (r.prices.length || r.ink || r.name.mid < lowest + 1.6 * step) rows.set(r.name, r);
    return false;
  });
  step = stepNow();
  for (const { name: t } of priceless) {
    // No price beside it: a heading, or a line about the dish above.
    const above = [...rows.keys()].filter(d => Math.abs(edge(d) - edge(t)) < 1.5 * high && d.mid < t.mid).sort((a, b) => b.mid - a.mid)[0];
    if (!named(t) && above && rows.get(above)!.prices.length && t.mid - above.mid < 0.85 * step && t.high < 1.05 * high) descriptions.set(above, [...(descriptions.get(above) ?? []), tidy(t.text)]);
    else headings.push({ place: t, name: tidy(t.text) });
  }

  // Several plain lines under each other with no price anywhere near: dishes whose
  // prices were missed. They go on the list with an empty price, not lost as headings.
  if (look) {
    const left = headings.filter(h => h.place.high < 1.3 * high && !named(h.place)).sort((a, b) => a.place.mid - b.place.mid);
    while (left.length) {
      const run = [left.shift()!];
      for (let i = 0; i < left.length; i++) {
        const last = run[run.length - 1].place, next = left[i].place;
        if (Math.abs(edge(next) - edge(last)) > 1.5 * high) continue;
        if (next.mid - last.mid > 2.2 * step || [...rows.keys()].some(d => Math.abs(edge(d) - edge(last)) < 1.5 * high && d.mid > last.mid && d.mid < next.mid)) break;
        run.push(...left.splice(i--, 1));
      }
      if (run.length < 3) continue;
      for (const h of run) {
        // The line on top names them, unless a taller one above does.
        if (h === run[0] && !headings.some(o => o.place.high >= 1.3 * high && Math.abs(edge(o.place) - edge(h.place)) < 3 * high && o.place.mid < h.place.mid && h.place.mid - o.place.mid < 2.2 * step)) continue;
        headings.splice(headings.indexOf(h), 1);
        rows.set(h.place, { name: h.place, prices: [] });
      }
    }
  }

  // Sizes stand above the prices they name.
  const label = (price: Place, dish: Place): string => {
    const over = sizes.filter(s => s.mid < dish.mid + high && Math.abs((s.left + s.right) / 2 - (price.left + price.right) / 2) < 1.6 * high + 0.05 * Math.abs(s.mid - price.mid))
      .sort((a, b) => b.mid - a.mid)[0];
    return over ? tidy(over.text) : '';
  };
  const spanOf = (r: Row): [number, number] => {
    const all = [r.name, ...r.prices, ...(r.other ? [r.other] : [])];
    return [Math.min(...all.map(p => p.left)), Math.max(...all.map(p => p.right))];
  };

  // Down each column, headings and dishes in order.
  const ordered = [...rows.values()].map(r => ({ r, span: spanOf(r) }));
  const columns: { span: [number, number]; rows: Row[] }[] = [];
  for (const { r, span } of ordered.sort((a, b) => a.r.name.mid - b.r.name.mid)) {
    // Lined up on one side, or centered under each other.
    const home = columns.find(c => Math.abs(edge(c.rows[c.rows.length - 1].name) - edge(r.name)) < 4 * high)
      ?? columns.find(c => { const over = c.rows[c.rows.length - 1].name; return Math.min(over.right, r.name.right) - Math.max(over.left, r.name.left) > 0.5 * Math.min(over.right - over.left, r.name.right - r.name.left); });
    if (home) { home.rows.push(r); home.span = [Math.min(home.span[0], span[0]), Math.max(home.span[1], span[1])]; }
    else columns.push({ span: [...span], rows: [r] });
  }
  columns.sort((a, b) => (arabic ? b.span[1] - a.span[1] : a.span[0] - b.span[0]));

  const sections: ReadSection[] = [];
  for (const column of columns) {
    const mine = headings.filter(h => {
      const m = (h.place.left + h.place.right) / 2, away = (c: { span: [number, number] }) => Math.max(0, c.span[0] - high - m, m - c.span[1] - high);
      return !away(column) || columns.every(c => c === column || away(c) > away(column)); // Outside them all: the nearest column's.
    });
    let current: ReadSection | null = null, at = -Infinity;
    for (const r of column.rows) {
      const over = mine.filter(h => h.place.mid < r.name.mid - 0.3 * high && h.place.mid > at);
      if (over.length || !current) {
        const last = over[over.length - 1];
        // The same heading in the other language, on the same line.
        const twin = last && over.find(h => h !== last && Math.abs(h.place.mid - last.place.mid) < 0.7 * last.place.high && isArabic(h.name) !== isArabic(last.name));
        const name: string = last ? (twin ? pair(last.name, twin.name) : last.name) : '';
        current = { name, dishes: [] };
        sections.push(current);
      }
      at = r.name.mid;
      const main = r.joined ? r.joined.name : tidy(r.name.text);
      const several = r.prices.length > 1;
      const found: ReadPrice[] = r.joined ? [{ label: '', ...r.joined.price }]
        : r.prices.map(p => ({ label: several ? label(p, r.name) : '', value: p.price!.value, sure: p.price!.sure }));
      if (arabic) found.reverse();
      current.dishes.push({
        name: r.other ? pair(main, tidy(r.other.text)) : main,
        description: (descriptions.get(r.name) ?? []).join(' '),
        nameSure: Math.min(r.name.sure, r.other?.sure ?? 1) >= NAME_SURE,
        prices: found.length ? found : [{ label: '', value: null, sure: false }],
        area: areaOf([r.name, ...(r.other ? [r.other] : []), ...r.prices].flatMap(p => p.quad)),
      });
    }
  }
  // A price without a name and a name without a price can mean that the list slipped by a row.
  const nameless = [...rows.values()].some(r => !r.joined && !r.name.text), empty = [...rows.values()].some(r => !r.joined && !r.prices.length);
  if ((nameless && empty) || !settled) for (const s of sections) for (const d of s.dishes) d.prices.forEach(p => { p.sure = false; });
  // When the rows can't be told apart either, every price may belong to the next dish: pass none of them on.
  if (nameless && !settled) for (const s of sections) for (const d of s.dishes) d.prices.forEach(p => { p.value = null; });
  return doubt(sections);
}

const areaOf = (points: readonly Point[]) => ({
  left: Math.min(...points.map(p => p.x)), top: Math.min(...points.map(p => p.y)), right: Math.max(...points.map(p => p.x)), bottom: Math.max(...points.map(p => p.y)),
});
const pair = (a: string, b: string) => (isArabic(a) ? `${b} | ${a}` : `${a} | ${b}`);

/** A price far from its neighbours is where a lost zero shows. Mark it, change nothing. */
function doubt(sections: ReadSection[]): ReadSection[] {
  for (const section of sections) {
    const known = section.dishes.flatMap(d => d.prices.flatMap(p => (p.value === null ? [] : [p.value])));
    const usual = median(known);
    const columns = Math.max(...section.dishes.map(d => d.prices.length));
    for (const dish of section.dishes) {
      const values = dish.prices.map(p => p.value);
      for (const p of dish.prices) {
        if (p.value === null) continue;
        if (known.length > 2 && (p.value < usual / 4 || p.value > usual * 4)) p.sure = false;
        if (dish.prices.length > 1 && !p.label) p.sure = false;
      }
      if (columns > 1 && dish.prices.length !== columns) dish.prices.forEach(p => { p.sure = false; });
      // Bigger sizes cost more. Out of order means one was misread.
      const up = values.every((v, i) => !i || v === null || values[i - 1] === null || v! > values[i - 1]!);
      const down = values.every((v, i) => !i || v === null || values[i - 1] === null || v! < values[i - 1]!);
      if (values.length > 2 && !up && !down) dish.prices.forEach(p => { p.sure = false; });
    }
  }
  return sections.filter(s => s.dishes.length);
}

/** Handwriting and fancy lettering give a list that takes longer to repair than to type. */
export function tooUnclear(sections: readonly ReadSection[]): boolean {
  const dishes = sections.flatMap(section => section.dishes);
  const lost = dishes.filter(dish => !dish.nameSure || dish.prices.every(price => price.value === null)).length;
  return dishes.length > 7 && lost >= 0.6 * dishes.length;
}
