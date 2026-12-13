import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { BackButton } from '../src/components/BackButton';
import { PrimaryButton } from '../src/components/PrimaryButton';
import { useOrderAlert } from '../src/components/OrderAlert';
import { db, isBackendLive } from '../src/data';
import { collectGroup, readGroup, type MealGroup } from '../src/data/mealGroup';
import type { CartItem, MenuItem, Restaurant } from '../src/data/types';
import { kitchenNoteTranslations, t, useT } from '../src/i18n';
import { checkoutAllergens } from '../src/lib/itemCustomization';
import { newCheckoutId } from '../src/lib/checkoutId';
import { useDirection } from '../src/lib/direction';
import { formatEgp, formatNumber } from '../src/lib/format';
import { groupConflicts, inviteCode, mealRequests, rebuildMeals } from '../src/lib/groupMeals';
import { effectiveIsOpen } from '../src/lib/openHours';
import { priceForLine, sameBasket, useCart } from '../src/store/cart';
import { useSession } from '../src/store/session';
import { font, radius } from '../src/theme';
import { makeStyles, ThemedStatusBar, useThemeColors } from '../src/themeProvider';

type Preview = { room: MealGroup; restaurant: Restaurant; menu: MenuItem[] };
type Action = Parameters<typeof readGroup>[0];
type Basket = ReturnType<typeof useCart.getState>;

// No invitation in analytics, URLs or persisted storage. Keep it when a friend
// visits the menu and comes back through the Cart tab.
let joined: { owner: string; code: string; expires: number } | null = null;
// Preserve an uncertain collection only for the same session and code lifetime.
// A replay can recover the original result, never a second set of requests.
let pending: { owner: string; room: MealGroup; attempt: string } | null = null;
useSession.subscribe((next, prev) => {
  if (next.phone !== prev.phone || !next.isSignedIn || next.favoriteItemsOwner?.id !== prev.favoriteItemsOwner?.id) {
    joined = null;
    pending = null;
  }
});

function guardBasket(cart: Basket, room: MealGroup) {
  if (cart.checkoutKey) throw new Error('orders.reorderPending');
  if (!cart.hydrated || (cart.lines.length && cart.restaurantId !== room.restaurant)) throw new Error('group.wrongCart');
  if (!room.host && (cart.aggregateAllergens.length || cart.kitchenNotes.trim() || cart.allergyReviewRequired)) {
    throw new Error('group.notes');
  }
}

export default function GroupScreen() {
  const owner = useSession(s => s.favoriteItemsOwner?.id);
  const member = useSession(s => s.isSignedIn && !!s.phone && s.phone !== 'guest');
  const locale = useSession(s => s.locale);
  return <Group key={JSON.stringify([member, owner, locale])} member={member} />;
}

function Group({ member }: { member: boolean }) {
  const router = useRouter();
  const dir = useDirection();
  const styles = useStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const showAlert = useOrderAlert();
  const translate = useT();
  const locale = useSession(s => s.locale);
  const lines = useCart(s => s.lines);
  const restaurantId = useCart(s => s.restaurantId);
  const restaurantName = useCart(s => s.restaurantName);
  const [view, setView] = useState<Preview | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const task = useRef(0);
  const locked = useRef(false);
  const [resumeCode, setResumeCode] = useState<string | null>(null);
  const room = view?.room;
  const host = room?.host;
  const sameVenue = !lines.length || restaurantId === room?.restaurant;
  const sent = Boolean(room?.requests.length);
  const mine = (menu: MenuItem[], active: MealGroup, cart: Basket) => {
    guardBasket(cart, active);
    const choices = mealRequests(cart.lines, menu, kitchenNoteTranslations);
    return { choices, lines: rebuildMeals(choices, menu, active.restaurant, t) };
  };

  async function run(work: (owner: string, current: () => boolean) => Promise<void>) {
    if (!isBackendLive || !member || locked.current) return;
    locked.current = true;
    const token = ++task.current;
    const session = useSession.getState();
    const current = () => token === task.current && session.phone === useSession.getState().phone &&
      useSession.getState().isSignedIn && session.favoriteItemsOwner?.id === useSession.getState().favoriteItemsOwner?.id;
    setBusy(true);
    setMessage('');
    try {
      const id = await db.auth.currentUserId();
      if (!id || !current() || (session.favoriteItemsOwner && session.favoriteItemsOwner.id !== id)) throw new Error('GROUP_UNAVAILABLE');
      await work(id, current);
    } catch (e) {
      if (current()) {
        const key = e instanceof Error ? e.message : '';
        setMessage(key === 'GROUP_CHANGED' ? 'group.changed' : key === 'GROUP_FULL' ? 'group.full'
          : key === 'INVALID_SELECTION' ? 'group.invalid' : key === 'CLOSED' ? 'restaurant.closed'
          : ['group.wrongCart', 'group.notes', 'orders.reorderPending', 'cart.updatedWhileReviewing'].includes(key)
            ? key : 'group.unavailable');
      }
    } finally {
      if (token === task.current) { setBusy(false); locked.current = false; }
    }
  }

  async function display(data: MealGroup | null, owner: string, current: () => boolean) {
    if (!current()) return;
    setCopied(false);
    setResumeCode(null);
    if (!data) { joined = null; setView(null); setCode(''); return; }
    const [restaurant, menu] = await Promise.all([db.restaurants.get(data.restaurant), db.menus.forRestaurant(data.restaurant)]);
    if (!restaurant || restaurant.verticalId !== 'food') throw new Error('GROUP_UNAVAILABLE');
    if (!current()) return;
    joined = data.host ? null : { owner, code: data.invite, expires: Date.parse(data.expires) };
    setView({ room: data, restaurant, menu: menu.items });
  }

  function load(op?: Action) {
    return run(async (owner, current) => {
      const resume = joined?.owner === owner && joined.expires > Date.now() ? joined.code : null;
      if (pending && (pending.owner !== owner || Date.parse(pending.room.expires) <= Date.now())) pending = null;
      if (resume && !op) setResumeCode(resume);
      if (pending && (!op || (op.p_action === 'open' && op.p_invite === pending.room.invite))) {
        await display(pending.room, owner, current);
        if (current()) setMessage('group.retry');
        return;
      }
      const action = op ?? (resume ? { p_action: 'open', p_invite: resume } : { p_action: 'mine' });
      const data = await readGroup(action, owner);
      if (current() && action.p_action === 'close') pending = null;
      await display(data, owner, current);
    });
  }
  useFocusEffect(useCallback(() => {
    void load();
    return () => { task.current++; locked.current = false; };
  }, [member]));

  // Validate the visible selections a second time against a fresh catalog
  // immediately before submission. Changed group revisions fail on the server.
  function submit() {
    if (!view || !room) return;
    const snapshot = useCart.getState();
    void run(async (owner, current) => {
      guardBasket(snapshot, room);
      const [restaurant, menu, profile] = await Promise.all([
        db.restaurants.get(room.restaurant), db.menus.forRestaurant(room.restaurant), db.user.getMe(),
      ]);
      if (!restaurant || !effectiveIsOpen(restaurant)) throw new Error('CLOSED');
      if (!current() || profile.id !== owner || !sameBasket(snapshot, useCart.getState())) throw new Error('cart.updatedWhileReviewing');
      if (!room.host) {
        const { choices } = mine(menu.items, room, snapshot);
        const data = await readGroup({ p_action: 'send', p_invite: room.invite, p_choices: choices }, owner);
        // The dishes now belong to the host's order. Leaving them in this
        // basket lets the friend check out the same food a second time.
        // clearEverywhere so the basket does not come back from another device.
        if (data && sameBasket(snapshot, useCart.getState())) await useCart.getState().clearEverywhere();
        if (data && current()) setView({ room: data, restaurant, menu: menu.items });
        return;
      }
      const incoming = room.requests.flatMap(req => rebuildMeals(req, menu.items, room.restaurant, t));
      const alerts = checkoutAllergens(snapshot.lines, [...snapshot.aggregateAllergens, ...(profile.allergyProfile ?? [])], kitchenNoteTranslations);
      if (groupConflicts(incoming, menu.items, alerts)) throw new Error('INVALID_SELECTION');
      if (pending?.room.invite !== room.invite || pending.room.revision !== room.revision) {
        pending = { owner, room, attempt: newCheckoutId() };
      }
      const attempt = pending;
      try {
        await collectGroup(room, owner, attempt.attempt);
      } catch (error) {
        if (pending === attempt && error instanceof Error && /GROUP_CHANGED|GROUP_UNAVAILABLE/.test(error.message)) pending = null;
        throw error;
      }
      if (pending !== attempt) return;
      if (!current() || !sameBasket(snapshot, useCart.getState())) throw new Error('cart.updatedWhileReviewing');
      snapshot.loadFromOrder({
        restaurantId: room.restaurant, restaurantName: restaurant.name, lines: [...snapshot.lines, ...incoming],
        kitchenNotes: snapshot.kitchenNotes, aggregateAllergens: snapshot.aggregateAllergens, allergyReviewRequired: true,
      });
      pending = null;
      setView(null);
      router.replace('/(tabs)/cart');
    });
  }

  let preview: CartItem[][] = [];
  let problem = '';
  if (view && room) {
    try {
      if (host) preview = room.requests.map(req => rebuildMeals(req, view.menu, room.restaurant, t));
      else if (lines.length) preview = [mine(view.menu, room, useCart.getState()).lines];
      if (!sameVenue) problem = 'group.wrongCart';
    } catch (e) {
      const key = e instanceof Error ? e.message : '';
      problem = ['group.wrongCart', 'group.notes', 'orders.reorderPending'].includes(key) ? key : 'group.invalid';
    }
  }
  const total = preview.flat().reduce((sum, line) => sum + priceForLine(line), 0);
  const body = (key: string) => <Text style={[styles.body, dir.text]}>{translate(key)}</Text>;
  const button = (key: string, press: () => void, variant: 'primary' | 'secondary' | 'ghost' = 'primary') =>
    <PrimaryButton disabled={busy} variant={variant} label={translate(key)} onPress={press} />;

  return <ScrollView style={styles.page} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: insets.bottom + 40, paddingHorizontal: 20, gap: 14 }}>
    <ThemedStatusBar />
    <View style={[dir.row, styles.row]}>
      <BackButton fallback="/(tabs)/cart" />
      <Text accessibilityRole="header" style={[styles.title, dir.text]}>{translate('group.title')}</Text>
      {busy && <ActivityIndicator color={colors.ink} />}
    </View>
    {Boolean(message) && <Text accessibilityRole="alert" style={[styles.notice, dir.text]}>{translate(message)}</Text>}
    {!isBackendLive ? body('group.unavailable') : !member ? <>
      {body('group.start')}
      {button('journey.signin', () => router.push('/signin'))}
    </> : !view || !room ? <>
      {body('group.start')}
      {restaurantId && lines.length > 0 && <View style={styles.card}>
        <Text style={[styles.heading, dir.text]}>{restaurantName}</Text>
        {button('group.create', () => load({ p_action: 'create', p_restaurant: restaurantId }))}
      </View>}
      <View style={styles.card}>
        <TextInput style={styles.input} accessibilityLabel={translate('group.code')} autoCapitalize="none" autoCorrect={false}
          placeholderTextColor={colors.ink3} placeholder={translate('group.code')} maxLength={48} value={code} onChangeText={setCode} />
        <PrimaryButton label={translate('group.join')} variant="secondary" disabled={!inviteCode(code) || busy}
          onPress={() => load({ p_action: 'open', p_invite: inviteCode(code)! })} />
      </View>
      {resumeCode && message && button('group.withdraw', () => load({ p_action: 'withdraw', p_invite: resumeCode }), 'ghost')}
      {message && button('common.retry', () => { joined = null; void load(); }, 'ghost')}
    </> : <>
      <Text style={[styles.title, dir.text]}>{view.restaurant.name}</Text>
      {host ? <View style={styles.card}>
        {body('group.invite')}
        <Text style={[styles.heading, dir.text]}>{translate('group.ends', { time: new Date(room.expires).toLocaleTimeString(locale, { hour:'2-digit', minute:'2-digit' }) })}</Text>
        {button(copied ? 'wallet.copied' : 'wallet.copy', async () => {
          try { if (await Clipboard.setStringAsync(room.invite)) { setCopied(true); return; } } catch {}
          setMessage('common.error');
        }, 'secondary')}
      </View> : <>
        {body('group.privacy')}
        {sent && body('group.sent')}
        {button('group.menu', () => router.push(`/restaurant/${room.restaurant}`), 'secondary')}
      </>}
      {host && !sent && body('group.wait')}
      {Boolean(problem) && body(problem)}
      {preview.map((batch, n) => <View key={n} style={styles.card}>
        <Text style={[styles.heading, dir.text]}>{host ? translate('group.person', { number: n + 1 }) : translate('group.mine')}</Text>
        {batch.map((line, i) => <View key={i} style={{ gap: 4 }}>
          <Text style={[styles.heading, dir.text]}>{formatNumber(line.quantity, locale)} × {line.name} · {formatEgp(priceForLine(line), locale)}</Text>
          {line.modifierChoices.map(c => <Text style={[styles.body, dir.text]} key={c.optionId}>{c.optionName}</Text>)}
          {Boolean(line.notes) && <Text style={[styles.body, dir.text]}>{line.notes}</Text>}
        </View>)}
      </View>)}
      {preview.length > 0 && !problem && <>
        <Text style={[styles.heading, dir.text]}>{translate('checkout.subtotal')} · {formatEgp(total, locale)}</Text>
        {button(host ? 'group.collect' : sent ? 'group.update' : 'group.send', submit)}
      </>}
      {message === 'group.unavailable' && button('group.exit', () => { setView(null); setCode(''); joined = null; setMessage(''); }, 'ghost')}
      {button('kitchens.customer.refresh', () => load({ p_action: 'open', p_invite: room.invite }), 'secondary')}
      {host ? button('group.close', () => showAlert(translate('group.close'), translate('group.discard'), [
        { text: translate('common.cancel'), style: 'cancel' },
        { text: translate('group.close'), style: 'destructive', onPress: () => load({ p_action: 'close', p_invite: room.invite }) },
      ]), 'ghost') : <>
        {sent && button('group.withdraw', () => load({ p_action: 'withdraw', p_invite: room.invite }), 'ghost')}
        {message !== 'group.unavailable' && button('group.exit', () => { joined = null; setView(null); setCode(''); setMessage(''); }, 'ghost')}
      </>}
    </>}
  </ScrollView>;
}

const useStyles = makeStyles(c => ({
  page: { flex: 1, backgroundColor: c.bg },
  row: { alignItems: 'center', gap: 12 },
  title: { fontSize: 24, fontWeight: font.weights.extrabold, color: c.ink, flexShrink: 1 },
  heading: { fontSize: 16, fontWeight: font.weights.bold, color: c.ink },
  body: { fontSize: 15, lineHeight: 22, color: c.ink2 },
  card: { gap: 12, padding: 16, backgroundColor: c.surface, borderRadius: radius.xl },
  input: { minHeight: 50, borderRadius: radius.md, backgroundColor: c.sand, paddingHorizontal: 12, color: c.ink, fontSize: 16 },
  notice: { padding: 14, color: c.ink, backgroundColor: c.accentSoft, borderRadius: radius.md, fontSize: 15 },
}));
