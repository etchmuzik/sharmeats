/** One reading of admin_partner_board_page. */
export type Switch = 'partners_open_themselves' | 'driver_papers_first' | 'cook_papers_first';
export interface Shop {
  id: string; name: string; service: string; area: string; phone: string | null; visible: boolean; open: boolean; since: string;
  shown_closed: boolean; missing: string[]; opens_itself: boolean; held: string[]; ready_since: string | null; opened_at: string | null; stopped_why: string | null;
  papers_seen_at: string | null; papers_checked: boolean; menu_files: number; signed_in: boolean;
}
export interface Driver {
  id: string; name: string; phone: string; vehicle: string; plate: string | null; active: boolean; approved: boolean; can_work: boolean; since: string;
  papers_checked: boolean; papers_seen_at: string | null; paper_refused: boolean; papers_waiting: boolean; rejected_before: boolean; signed_in: boolean;
}
export interface Board {
  switches: Record<Switch, boolean>;
  total: number;
  counts: Partial<Record<Turn, number>>;
  items: ({ turn: Turn } & ({ kind: 'restaurant'; record: Shop } | { kind: 'driver'; record: Driver }))[];
  cooks_waiting: number; claims_waiting: number; applications_waiting: number; calls_waiting: number;
  unfinished: { kind: string; name: string | null; shop: string | null; phone: string; since: string }[];
}

/** you: waits for the team. them: waits for the partner. unseen: working, papers not seen. ready: nothing to do. */
export type Turn = 'you' | 'them' | 'unseen' | 'ready' | 'off';
export interface Place { turn: Turn; says: string }

const HELD: Record<string, string> = {
  similar_name: 'its name is close to another place', test_words: 'its name or a dish looks like a test', odd_price: 'a dish costs under 5 or over 3,000 EGP',
  shared_phone: 'its phone number belongs to another place too', shared_payout: 'its payout account belongs to another place too',
  many_today: 'five places already opened by themselves in the last day', switched_off: 'opening by itself is switched off', refused: 'the last check before opening failed',
};
/** English for the team, then the two languages of the message. */
const MISSING: Record<string, [string, string, string]> = {
  login: ['sign-in', 'sign in to the dashboard', 'سجّل الدخول للوحة التحكم'],
  terms: ['partner terms', 'accept the partner terms', 'وافق على شروط الشركاء'],
  payout: ['payout details', 'add where we pay you', 'اكتب بيانات استلام الفلوس'],
  pin: ['map pin', 'put the pin on the map', 'حط الدبوس على الخريطة'],
  dishes: ['five dishes with prices', 'add your menu with prices', 'ضيف المنيو بالأسعار'],
  papers: ['business papers', 'send your business papers', 'ابعت مستندات النشاط'],
};
const list = (words: string[]) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
const needs = (s: Shop) => list(s.missing.map(key => key === 'dishes' && s.service !== 'food' ? 'products with prices' : MISSING[key]?.[0] ?? key));
const day = (at: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Cairo' }).format(new Date(at));

/** Same source as Claims and KYC, independent of a shop's current opening hours. */
export const shownClosed = (s: Shop) => s.shown_closed;

export function placeShop(s: Shop): Place {
  if (shownClosed(s)) {
    return s.missing.length ? { turn: 'them', says: `Customers see it as closed. Still needs: ${needs(s)}.` }
      : { turn: 'you', says: 'Customers see it as closed. Complete. It waits for your approval.' };
  }
  if (s.visible) return { turn: 'ready', says: `${s.opened_at ? `Opened by itself on ${day(s.opened_at)}` : 'Visible to customers'}, ${s.open ? 'taking orders' : 'closed for now'}.` };
  if (s.stopped_why === 'hidden') return { turn: 'off', says: 'Hidden. It won’t open by itself again.' };
  if (s.menu_files > 0 && s.missing.includes('dishes')) return { turn: 'you', says: `Their menu is here (${s.menu_files} ${s.menu_files === 1 ? 'file' : 'files'}) and has to become dishes.` };
  if (s.missing.length) return { turn: 'them', says: `Still needs: ${needs(s)}.` };
  if (s.service !== 'food') return { turn: 'you', says: 'Check its products, then approve it on Onboarding.' };
  if (s.held.length) return { turn: 'you', says: `Complete. It waits for you because ${list(s.held.map(key => HELD[key] ?? key))}.` };
  if (!s.opens_itself) return { turn: 'you', says: 'Complete. It waits for your approval.' };
  return { turn: 'ready', says: 'Complete. It opens by itself half an hour after the last menu change.' };
}

export function placeDriver(d: Driver, papersFirst: boolean): Place {
  const seen = d.papers_checked || d.papers_seen_at !== null;
  const how = d.papers_checked ? 'Papers checked.' : d.papers_seen_at ? `Papers seen by hand on ${day(d.papers_seen_at)}.` : 'Nobody has seen their papers.';
  const here = d.signed_in ? '' : ' Not signed in to the app yet.';
  if (!d.active) return { turn: 'off', says: `Paused. ${how}` };
  if (d.paper_refused) return { turn: 'them', says: 'Stopped: you refused one of their papers. They send a new photo in the app.' };
  if (d.papers_waiting) return { turn: 'you', says: `Their papers are waiting for your check.${d.can_work ? ' They can work meanwhile.' : ''}` };
  if (d.approved && d.can_work) return { turn: seen ? 'ready' : 'unseen', says: `Can work. ${how}${here}` };
  if (d.rejected_before && !d.approved) return { turn: 'you', says: 'You said no to this number before. Let them start only if that changed.' };
  if (!seen && papersFirst) return { turn: 'them', says: `Can’t work until you have seen their papers.${here}` };
  return { turn: 'you', says: `Waiting for your approval. ${how}${here}` };
}

/** What is left, ready to send by hand in both languages. */
export function reminder(s: Shop): string {
  const steps = s.missing.map(key => MISSING[key]).filter(Boolean);
  return `أهلاً، معاك شرم إيتس. فاضل خطوات بسيطة عشان ${s.name} ${s.visible ? 'يستقبل طلبات' : 'يظهر للعملا'}:\n${steps.map(step => `• ${step[2]}`).join('\n')}\nكمّل من هنا: https://merchant.sharmeats.online/?lang=ar`
    + `\n\nHello, this is Sharm Eats. A few steps are left before customers can ${s.visible ? 'order from' : 'see'} ${s.name}:\n${steps.map(step => `• ${step[1]}`).join('\n')}\nContinue here: https://merchant.sharmeats.online/?lang=en`;
}
