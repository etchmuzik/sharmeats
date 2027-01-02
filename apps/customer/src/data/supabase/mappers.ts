import { customerRestaurant } from '../../lib/ownedStorefronts';
import { hasValidPin } from '../../lib/nearbyAddress';
import { timestampMs } from '../../lib/timestampMs';
import type {
  Address,
  Cuisine,
  Hotel,
  MenuItem,
  MenuSection,
  Order,
  PaymentMethod,
  Restaurant,
  RewardsHistoryEntry,
  RewardsStatus,
  Rider,
  User,
} from '../types';

const FOOD_CUISINES: ReadonlySet<string> = new Set<Cuisine>([
  'italian',
  'seafood',
  'egyptian',
  'sushi',
  'healthy',
  'burgers',
  'cafe',
  'asian',
  'pizza',
  'breakfast',
  'late_night',
  'street_food',
  'sweets',
]);

/**
 * Compatibility decoder for rows cached before the Package 07 database guard.
 * The server now refuses vertical ids in restaurants.cuisines, but a rolling
 * deployment or offline cache can briefly contain an older row. Fail closed:
 * only the known food vocabulary reaches customer filters and labels.
 */
function foodCuisines(values: readonly string[]): Cuisine[] {
  return values.filter((value): value is Cuisine => FOOD_CUISINES.has(value));
}

/**
 * The order's address_snapshot jsonb is a verbatim copy of the snake_case
 * `addresses` row (place_order does to_jsonb(v_addr)). The UI reads the camelCase
 * Address shape (hotelName, roomNumber, handoff, …), so a raw passthrough makes
 * hotel name/room/handoff render blank on tracking. Normalize keys here. Accepts
 * an already-camelCase object too (idempotent) so it's safe for any caller.
 */
function normalizeAddressSnapshot(raw: unknown): Address | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const a = raw as Record<string, unknown>;
  const pick = (camel: string, snake: string) => a[camel] ?? a[snake];
  return {
    id: (pick('id', 'id') as string) ?? '',
    kind: (pick('kind', 'kind') as Address['kind']) ?? 'street',
    label: (pick('label', 'label') as string) ?? '',
    hotelId: (pick('hotelId', 'hotel_id') as string) ?? undefined,
    hotelName: (pick('hotelName', 'hotel_name') as string) ?? undefined,
    roomNumber: (pick('roomNumber', 'room_number') as string) ?? undefined,
    handoff: (pick('handoff', 'handoff') as Address['handoff']) ?? undefined,
    streetText: (pick('streetText', 'street_text') as string) ?? undefined,
    building: (pick('building', 'building') as string) ?? undefined,
    apartment: (pick('apartment', 'apartment') as string) ?? undefined,
    landmark: (pick('landmark', 'landmark') as string) ?? undefined,
    beachName: (pick('beachName', 'beach_name') as string) ?? undefined,
    isDefault: Boolean(pick('isDefault', 'is_default')),
    // [H-CUST1] place_order (mig 057) now stamps lat/lng into the snapshot so the
    // tracking map can place the real destination pin (the raw `geo` WKB is not
    // usable client-side). Older orders lack these → undefined → the screen
    // falls back to SHARM_CENTER as before.
    lat: typeof a.lat === 'number' ? (a.lat as number) : undefined,
    lng: typeof a.lng === 'number' ? (a.lng as number) : undefined,
  };
}

export interface RestaurantRow {
  id: string;
  slug: string;
  name: string;
  cuisines: string[];
  cuisine_label: string;
  cover_image: string;
  logo: string | null;
  logo_url?: string | null;
  zone: string;
  rating: number;
  rating_count: number;
  prep_time_low: number;
  prep_time_high: number;
  delivery_fee_egp: number;
  min_order_egp: number;
  geo?: unknown;
  distance_meters: number;
  tourist_safe: boolean;
  is_open: boolean;
  accepts_cash?: boolean;
  is_open_24h: boolean | null;
  promo: string | null;
  featured: boolean | null;
  description: string;
  phone: string | null;
  address: string | null;
  website: string | null;
  /** Absent until migration 126 is applied — the mapper must tolerate that. */
  merchant_type?: 'third_party' | 'own_brand' | null;
}

export function rowToRestaurant(r: RestaurantRow): Restaurant {
  return customerRestaurant({
    id: r.id,
    slug: r.slug,
    name: r.name,
    // Vertical identity (Package 07 A). Defaults to 'food' so an older backend
    // row without the column maps to today's behaviour rather than undefined.
    verticalId: ((r as { vertical_id?: string }).vertical_id ?? 'food') as Restaurant['verticalId'],
    cuisines: foodCuisines(r.cuisines),
    cuisineLabel: r.cuisine_label,
    coverImage: r.cover_image,
    // A merchant upload supersedes the original catalogue logo.
    logo: [r.logo_url, r.logo].map(url => url?.trim()).find(url => url && /^https:\/\//i.test(url)),
    zone: r.zone as Restaurant['zone'],
    rating: r.rating,
    ratingCount: r.rating_count,
    prepTimeLow: r.prep_time_low,
    prepTimeHigh: r.prep_time_high,
    deliveryFeeEgp: r.delivery_fee_egp,
    minOrderEgp: r.min_order_egp,
    ...parseGeoPoint(r.geo),
    distanceMeters: r.distance_meters,
    touristSafe: r.tourist_safe,
    isOpen: r.is_open,
    acceptsCash: r.accepts_cash,
    availability: null,
    isOpen24h: r.is_open_24h ?? undefined,
    promo: r.promo ?? undefined,
    featured: r.featured ?? undefined,
    description: r.description,
    phone: r.phone ?? undefined,
    address: r.address ?? undefined,
    website: r.website ?? undefined,
    // Strict equality: undefined/null/'third_party' all mean "not ours", so a
    // pre-126 backend simply renders no chip.
    isOwnBrand: r.merchant_type === 'own_brand' ? true : undefined,
  });
}

interface HotelRow {
  id: string;
  name: string;
  brand: string | null;
  zone: string;
  reception_phone: string;
  verified: boolean;
}

export function rowToHotel(h: HotelRow): Hotel {
  return {
    id: h.id,
    name: h.name,
    brand: h.brand,
    zone: h.zone as Hotel['zone'],
    receptionPhone: h.reception_phone,
    verified: h.verified,
  };
}

interface AddressRow {
  id: string;
  kind: 'hotel' | 'street' | 'beach_pin';
  label: string;
  hotel_id: string | null;
  hotel_name: string | null;
  room_number: string | null;
  handoff: 'lobby' | 'reception' | 'poolside' | null;
  street_text: string | null;
  building: string | null;
  apartment: string | null;
  landmark: string | null;
  beach_name: string | null;
  is_default: boolean;
  geo?: unknown;
}

/** PostGIS geography(Point,4326). Both wire formats put longitude first. */
export function parseGeoPoint(geo: unknown): { lat: number; lng: number } | null {
  if (typeof geo === 'string') {
    // As in the driver app's parseWkbPoint, require a 2D little-endian
    // Point with SRID 4326, followed by exactly two float64 coordinates.
    if (!/^0101000020e6100000[0-9a-f]{32}$/i.test(geo)) return null;
    const bytes = new Uint8Array(16);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(geo.slice(18 + 2 * i, 20 + 2 * i), 16);
    }
    const view = new DataView(bytes.buffer);
    const point = { lng: view.getFloat64(0, true), lat: view.getFloat64(8, true) };
    return hasValidPin(point) ? point : null;
  }
  if (geo && typeof geo === 'object' && 'type' in geo && geo.type === 'Point'
    && 'coordinates' in geo && Array.isArray(geo.coordinates) && geo.coordinates.length === 2) {
    const [lng, lat] = geo.coordinates;
    const point = { lng, lat };
    return hasValidPin(point) ? point : null;
  }
  return null;
}

export function rowToAddress(a: AddressRow): Address {
  return {
    id: a.id,
    kind: a.kind,
    label: a.label,
    hotelId: a.hotel_id ?? undefined,
    hotelName: a.hotel_name ?? undefined,
    roomNumber: a.room_number ?? undefined,
    handoff: a.handoff ?? undefined,
    streetText: a.street_text ?? undefined,
    building: a.building ?? undefined,
    apartment: a.apartment ?? undefined,
    landmark: a.landmark ?? undefined,
    beachName: a.beach_name ?? undefined,
    isDefault: a.is_default,
    ...parseGeoPoint(a.geo),
  };
}

interface PaymentMethodRow {
  id: string;
  kind: string;
  label: string;
  subline: string;
  is_default: boolean;
}

export function rowToPaymentMethod(p: PaymentMethodRow): PaymentMethod {
  return {
    id: p.id,
    kind: p.kind as PaymentMethod['kind'],
    label: p.label,
    subline: p.subline,
    isDefault: p.is_default,
  };
}

interface UserRow {
  id: string;
  phone: string;
  display_name: string;
  email: string | null;
  default_address_id: string | null;
  default_payment_method_id: string | null;
  preferred_currency: 'EGP' | 'EUR' | 'USD' | 'GBP' | 'RUB';
  locale: 'en' | 'ar' | 'ru' | 'it' | 'de';
  allergy_profile: string[] | null;
  // Added by migration 106 (versioned ToS acceptance). Optional here so the
  // mapper still compiles against a users row selected before 106 is applied.
  terms_accepted_version?: string | null;
  created_at: string;
}

export function rowToUser(u: UserRow): User {
  return {
    id: u.id,
    phone: u.phone,
    displayName: u.display_name,
    email: u.email ?? undefined,
    defaultAddressId: u.default_address_id ?? undefined,
    defaultPaymentMethodId: u.default_payment_method_id ?? undefined,
    preferredCurrency: u.preferred_currency,
    locale: u.locale,
    allergyProfile: (u.allergy_profile ?? []) as User['allergyProfile'],
    termsAcceptedVersion: u.terms_accepted_version ?? undefined,
    createdAt: new Date(u.created_at).getTime(),
  };
}

interface MenuSectionRow {
  id: string;
  name: string;
}

export function rowToMenuSection(s: MenuSectionRow): MenuSection {
  return { id: s.id, name: s.name };
}

interface MenuItemRow {
  id: string;
  restaurant_id: string;
  section_id: string;
  name: string;
  description: string;
  price_egp: number;
  image: string;
  flags: string[];
  is_available: boolean;
  item_in_stock?: boolean;
  // Catalog identity, nullable in the database for every food row. Declared
  // optional AND nullable because this row shape is also satisfied by cached
  // payloads written before these columns were selected.
  sku?: string | null;
  barcode?: string | null;
  unit?: string | null;
  requires_prescription?: boolean | null;
}

export function rowToMenuItem(i: MenuItemRow): MenuItem {
  return {
    id: i.id,
    restaurantId: i.restaurant_id,
    sectionId: i.section_id,
    name: i.name,
    description: i.description,
    priceEgp: i.price_egp,
    image: i.image,
    flags: i.flags as MenuItem['flags'],
    isAvailable: i.item_in_stock ?? i.is_available,
    modifiers: [],
    // Catalog identity. The menu query already selects '*', so these arrived
    // from the database all along and were simply dropped here -- which is why
    // a pharmacy's prescription-only item was indistinguishable from sunscreen.
    // `?? undefined` rather than passing null through: the type models "this
    // item has no unit" as absence, and a null would render as the string
    // "null" in any careless template.
    sku: i.sku ?? undefined,
    barcode: i.barcode ?? undefined,
    unit: i.unit ?? undefined,
    requiresPrescription: i.requires_prescription ?? undefined,
  };
}

interface RiderRow {
  id: string;
  name: string;
  photo: string;
  plate: string;
  vehicle: 'scooter' | 'motorbike' | 'bicycle' | 'car';
  rating: number;
}

export function rowToRider(r: RiderRow): Rider {
  return {
    id: r.id,
    name: r.name,
    photo: r.photo,
    plate: r.plate,
    vehicle: r.vehicle,
    rating: r.rating,
  };
}

interface OrderRow {
  id: string;
  short_code: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  address_id: string;
  address_snapshot: Address;
  items: Order['items'];
  subtotal_egp: number;
  delivery_fee_egp: number;
  tax_egp: number;
  service_fee_egp?: number | null;
  small_order_fee_egp?: number | null;
  tip_egp: number;
  discount_egp?: number | null;
  promo_code?: string | null;
  total_egp: number;
  payment_method_kind: string;
  payment_label: string;
  payment_status: string | null;
  status: Order['status'];
  history: Order['history'];
  placed_at: string;
  delivered_at: string | null;
  eta_at: string;
  sla_minutes: number;
  rider: Rider | null;
  rating_food: number | null;
  rating_delivery: number | null;
  rating_comment: string | null;
  kitchen_notes: string | null;
  dropoff_preference: Order['dropoffPreference'] | null;
  dropoff_note: string | null;
  item_recovery_id?: string | null;
  aggregate_allergens: string[] | null;
  scheduled_for: string | null;
}

export function rowToOrder(o: OrderRow): Order {
  return {
    id: o.id,
    itemRecoveryId: o.item_recovery_id,
    // Snapshotted at placement (mig 157), never a live join.
    verticalId: ((o as { vertical_id?: string }).vertical_id ?? 'food') as Order['verticalId'],
    shortCode: o.short_code,
    userId: o.user_id,
    restaurantId: o.restaurant_id,
    restaurantName: o.restaurant_name,
    addressId: o.address_id,
    addressSnapshot: normalizeAddressSnapshot(o.address_snapshot) ?? o.address_snapshot,
    // Server item lines have no lineId (place_order omits it); synthesize a stable
    // one so React keys + any line-keyed UI work. Other fields pass through.
    items: Array.isArray(o.items)
      ? o.items.map((it, i) => ({
          ...it,
          lineId: (it as { lineId?: string }).lineId ?? `${o.id}-${i}`,
        }))
      : // Non-array items → []. A null/undefined items would otherwise pass
        // through and crash any .map() in the order UI (mirrors the history
        // coercion below).
        [],
    subtotalEgp: o.subtotal_egp,
    deliveryFeeEgp: o.delivery_fee_egp,
    taxEgp: o.tax_egp,
    // Default 0 for rows written before mig 096 added these columns.
    serviceFeeEgp: o.service_fee_egp ?? 0,
    smallOrderFeeEgp: o.small_order_fee_egp ?? 0,
    tipEgp: o.tip_egp,
    discountEgp: o.discount_egp ?? undefined,
    promoCode: o.promo_code ?? undefined,
    totalEgp: o.total_egp,
    paymentMethodKind: o.payment_method_kind as Order['paymentMethodKind'],
    paymentLabel: o.payment_label,
    paymentStatus: (o.payment_status ?? undefined) as Order['paymentStatus'],
    status: o.status,
    history: Array.isArray(o.history) ? o.history.flatMap(entry => {
      if (!entry || typeof entry.status !== 'string') return [];
      const at = timestampMs(entry.at);
      return at === undefined ? [] : [{ ...entry, at }];
    }) : [],
    placedAt: timestampMs(o.placed_at) ?? Date.now(),
    deliveredAt: timestampMs(o.delivered_at),
    etaAt: timestampMs(o.eta_at) ?? Date.now(),
    slaMinutes: o.sla_minutes,
    customerPhone: (o as { customer_phone?: string | null }).customer_phone ?? undefined,
    rider: o.rider ?? undefined,
    ratingFood: o.rating_food ?? undefined,
    ratingDelivery: o.rating_delivery ?? undefined,
    ratingComment: o.rating_comment ?? undefined,
    kitchenNotes: o.kitchen_notes ?? undefined,
    dropoffPreference: o.dropoff_preference ?? undefined,
    dropoffNote: o.dropoff_note ?? undefined,
    aggregateAllergens: (o.aggregate_allergens ?? undefined) as Order['aggregateAllergens'],
    scheduledFor: timestampMs(o.scheduled_for),
  };
}

export function rowToRewardsStatus(row: {
  tier: string;
  points_balance: number;
  points_rolling_12mo: number;
}): RewardsStatus {
  return {
    tier: row.tier as RewardsStatus['tier'],
    pointsBalance: row.points_balance,
    pointsRolling12mo: row.points_rolling_12mo,
  };
}

export function rowToRewardsHistoryEntry(row: {
  id: string;
  delta_points: number;
  reason: string;
  ref_order_id: string | null;
  created_at: string;
}): RewardsHistoryEntry {
  return {
    id: row.id,
    deltaPoints: row.delta_points,
    reason: row.reason as RewardsHistoryEntry['reason'],
    refOrderId: row.ref_order_id,
    createdAt: timestampMs(row.created_at) ?? Date.now(),
  };
}
