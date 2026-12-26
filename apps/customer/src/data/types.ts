export type Cuisine =
  | 'italian'
  | 'seafood'
  | 'egyptian'
  | 'sushi'
  | 'healthy'
  | 'burgers'
  | 'cafe'
  | 'asian'
  | 'pizza'
  | 'breakfast'
  | 'late_night'
  | 'street_food'
  | 'sweets'
;
// 'grocery' | 'pharmacy' removed from the Cuisine union (Package 07 Program A):
// verticals, not cuisines. VerticalId is their home.

export type ItemFlag =
  | 'halal'
  | 'vegetarian'
  | 'vegan'
  | 'contains_pork'
  | 'contains_alcohol'
  | 'contains_nuts'
  | 'spicy'
  | 'glutenfree';

export type AllergyKey =
  | 'nuts'
  | 'gluten'
  | 'dairy'
  | 'shellfish'
  | 'eggs'
  | 'soy'
  | 'spicy'
  | 'sesame';

export const ALLERGY_KEYS: readonly AllergyKey[] = [
  'nuts',
  'gluten',
  'dairy',
  'shellfish',
  'eggs',
  'soy',
  'spicy',
  'sesame',
] as const;

/**
 * Maps user-facing allergies to item flags so we can render conflict warnings
 * when an item carries a flag the user has opted to avoid. Only the subset of
 * allergens that have a corresponding ItemFlag participates in conflict checks.
 * Note: pork and alcohol are halal/dietary signals — surfaced via FlagBadge on
 * items, not user-toggleable here.
 */
export const ALLERGY_TO_FLAG: Partial<Record<AllergyKey, ItemFlag>> = {
  nuts: 'contains_nuts',
  spicy: 'spicy',
};

export type Zone =
  | 'naama'
  | 'hadaba'
  | 'nabq'
  | 'old_market'
  | 'soho'
  | 'sharks_bay'
  | 'el_salam'
  | 'mubarak_7'
  | 'el_rowaisat'
  | 'hay_el_nour'
  | 'el_hadaba_residential';

export interface Hotel {
  id: string;
  name: string;
  brand: string | null;
  zone: Zone;
  receptionPhone: string;
  verified: boolean;
}

/**
 * Commerce vertical (Package 07 Program A).
 *
 * Answers "what commerce workflow is this?" -- distinct from cuisine/category,
 * which answers "what kind, WITHIN that vertical". A vertical owns its own
 * category list and customer vocabulary, so grocery/pharmacy must never be
 * modelled as food cuisines.
 *
 * The server is authoritative for whether a vertical is visible at all
 * (verticals.launch_stage + can_view_vertical). This field is identity, not
 * permission: a client must never infer orderability from it.
 */
export type VerticalId = 'food' | 'grocery' | 'pharmacy';

/**
 * A vertical the current account may enter, as served by the
 * verticals_public_read policy. The server supplies English and Arabic names.
 * The app translates known service categories into its other supported locales.
 */
export interface Vertical {
  id: VerticalId;
  nameEn: string;
  nameAr: string;
  /** DB icon slug (utensils / shopping-cart / pill), mapped to Icon intents in the UI. */
  icon?: string;
}

export type DeliverySlotReason = 'open' | 'manual_closed' | 'paused' | 'outside_hours' | 'too_soon'
  | 'out_of_range' | 'route_unverified' | 'scheduling_disabled';

export interface CheckoutDeliverySlot {
  deliveryAt: number;
  available: boolean;
  reason: DeliverySlotReason;
  prepStartAt: number | null;
  pickupAt: number | null;
}

export interface RestaurantAvailability {
  isOpen: boolean;
  reason: 'open' | 'manual_closed' | 'paused' | 'outside_hours';
  evaluatedAt: number;
  nextOpenAt: number | null;
  scheduleConfigured: boolean;
}

export type SponsoredSlot = 'home' | 'browse';
export type SponsoredEvent = 'view' | 'tap';
export interface SponsoredPlacement {
  id: string;
  restaurantId: string;
  remainingSeconds: number;
}

export interface Restaurant {
  /** Unknown on legacy data. Only an explicit false rules out cash. */
  acceptsCash?: boolean;
  id: string;
  slug: string;
  name: string;
  /** Which commerce vertical this merchant trades in. Defaults to food. */
  verticalId: VerticalId;
  cuisines: Cuisine[];
  cuisineLabel: string;
  coverImage: string;
  logo?: string;
  zone: Zone;
  rating: number;
  ratingCount: number;
  prepTimeLow: number;
  prepTimeHigh: number;
  deliveryFeeEgp: number;
  minOrderEgp: number;
  /** Public pickup point, when supplied by the merchant. */
  lat?: number;
  lng?: number;
  distanceMeters: number;
  touristSafe: boolean;
  isOpen: boolean;
  /** Null when live availability could not be verified. Fixtures use their declared isOpen. */
  availability?: RestaurantAvailability | null;
  isOpen24h?: boolean;
  promo?: string;
  featured?: boolean;
  description: string;
  /** Public contact/location metadata (present for real directory-sourced venues). */
  phone?: string;
  address?: string;
  website?: string;
  /**
   * Company-owned virtual brand (cloud kitchen). Drives the mandatory
   * "Sharm Eats Kitchen" disclosure chip — customers must always be able to
   * tell an own brand from an independent partner (mig 126; CPL 181/2018
   * honesty standard). Undefined until the backend column exists.
   */
  isOwnBrand?: boolean;
}

export interface ModifierOption {
  id: string;
  name: string;
  priceDeltaEgp: number;
  isDefault?: boolean;
  isAvailable?: boolean;
  maxQuantity?: number;
  restockAt?: string;
  /** Optional emoji/icon for visual add-on cards (e.g. '🧀', '🥓'). */
  icon?: string;
  /** Optional thumbnail image URL for premium add-on cards. */
  image?: string;
  /** Short tagline shown under the option name (e.g. "double portion"). */
  subtitle?: string;
  /** Mark a popular/recommended option to highlight it. */
  popular?: boolean;
  /** Item flags this option adds (e.g. adding bacon → contains_pork). */
  addsFlags?: ItemFlag[];
}

/**
 * How a modifier group is presented. The data is the same set/min/max system;
 * `style` just picks the right UI:
 *  - 'list'        classic radio/checkbox rows (default)
 *  - 'ingredients' tap-to-remove chips for included ingredients (no-onions etc.)
 *  - 'addons'      visual add-on cards with icon/price (extra cheese, sauces)
 *  - 'builder'     a labeled step in a build-your-own flow (bread→protein→…)
 *  - 'size'        segmented size selector (Regular / Large / XL)
 */
export type ModifierStyle = 'list' | 'ingredients' | 'addons' | 'builder' | 'size';

export interface Modifier {
  id: string;
  name: string;
  required: boolean;
  minSelect: number;
  maxSelect: number;
  options: ModifierOption[];
  /** Presentation hint (defaults to 'list'). */
  style?: ModifierStyle;
  /** Optional helper line under the group title. */
  subtitle?: string;
  /** For 'builder' steps: the step order within the build flow. */
  step?: number;
}

export interface MenuSection {
  id: string;
  name: string;
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  sectionId: string;
  name: string;
  description: string;
  priceEgp: number;
  image: string;
  flags: ItemFlag[];
  isAvailable: boolean;
  modifiers: Modifier[];
  /**
   * CATALOG IDENTITY — populated for every vertical, meaningful mostly outside
   * food. These columns have existed on menu_items since the category-agnostic
   * schema landed, but `rowToMenuItem` discarded them, so the app could not
   * tell a 1 L carton from a 6-pack, or a prescription medicine from sunscreen.
   *
   * Optional because a food item legitimately has none of them, and because a
   * cached item from a build before this shipped will not carry them either.
   */
  sku?: string;
  barcode?: string;
  /** Sold-by unit: '1 L', '500 g', '30 pcs'. Shown next to the price. */
  unit?: string;
  /**
   * The item cannot be dispensed without a valid prescription.
   *
   * SAFETY-RELEVANT, not cosmetic: pharmacy is live and its catalog already
   * contains a prescription-only antibiotic. Without this the app renders it
   * identically to sunscreen, and a customer only discovers the requirement
   * when the driver refuses to hand it over. The server enforces the rule
   * regardless (mig 160); this is what makes it VISIBLE before checkout.
   */
  requiresPrescription?: boolean;
}

export type AddressKind = 'hotel' | 'street' | 'beach_pin';

export type DropoffPreference =
  | 'hand_to_me'
  | 'leave_at_door'
  | 'meet_outside'
  | 'no_bell'
  | 'call_on_arrival';

export interface Address {
  id: string;
  kind: AddressKind;
  label: string;
  hotelId?: string;
  hotelName?: string;
  roomNumber?: string;
  handoff?: 'lobby' | 'reception' | 'poolside';
  streetText?: string;
  building?: string;
  apartment?: string;
  landmark?: string;
  beachName?: string;
  isDefault?: boolean;
  /**
   * GPS pin (WGS84). Captured for EVERY address kind — even hotels get a pin so
   * the driver always has a map point. Maps to the PostGIS `geo` column.
   */
  lat?: number;
  lng?: number;
}

export type PaymentMethodKind =
  | 'cash'
  | 'fawry'
  | 'vodafone_cash'
  | 'instapay'
  | 'card'
  | 'apple_pay';

export interface PaymentMethod {
  id: string;
  kind: PaymentMethodKind;
  label: string;
  subline: string;
  isDefault?: boolean;
}

export interface CartItemModifierChoice {
  modifierId: string;
  modifierName: string;
  optionId: string;
  optionName: string;
  /** For repeated extras, the display name and delta cover all servings per meal. */
  priceDeltaEgp: number;
  quantity?: number;
  unitPriceDeltaEgp?: number;
  catalogOptionName?: string;
}

export interface CartItem {
  lineId: string;
  /** Authoritative extended total on a historical order snapshot. */
  lineTotalEgp?: number;
  itemId: string;
  restaurantId: string;
  name: string;
  basePriceEgp: number;
  image: string;
  quantity: number;
  modifierChoices: CartItemModifierChoice[];
  notes?: string;
  /** Free text only; older and server-saved lines may only carry the complete notes. */
  customerNote?: string;
  allergens?: AllergyKey[];
}

/**
 * Server-side cart preparation (mig 145, `prepare_cart`).
 *
 * Used for the three repeat-order entry points — Orders-tab reorder, saved
 * presets and a restored cart — so all three see the SAME live prices,
 * availability and store state that `place_order` will apply at checkout.
 *
 * Advisory only. Nothing here is authoritative: `place_order` revalidates
 * everything, and no value from this response is ever sent back to the server
 * as a price.
 */
export type PreparedCartIssueCode =
  | 'ITEM_NOT_FOUND'
  | 'ITEM_UNAVAILABLE'
  | 'MODIFIER_GONE'
  | 'MODIFIER_QUANTITY_CHANGED'
  | 'REQUIRED_MODIFIER_MISSING'
  | 'INVALID_QTY';

export interface CheckoutQuote {
  deliveryFeeEgp: number;
  serviceFeeEgp: number;
  smallOrderFeeEgp: number;
  discountEgp: number;
  totalEgp: number;
  minimumOrderEgp: number;
  belowMinimum: boolean;
}

export interface PreparedCartIssue {
  code: PreparedCartIssueCode;
  /** Position in the submitted cart, so the UI can point at the right line. */
  index: number;
  itemId?: string;
  name?: string;
  /** Names of the required modifier groups with nothing selected. */
  modifiers?: string[];
}

export interface PreparedCartLine {
  index: number;
  itemId: string;
  name: string;
  image: string | null;
  /** Today's price, not the price the past order paid. */
  unitPriceEgp: number;
  quantity: number;
  modifierChoices: CartItemModifierChoice[];
  lineTotalEgp: number;
  notes: string | null;
}

export interface PreparedCart {
  restaurantId: string;
  /** is_active AND is_open — the client cannot determine this from a menu. */
  restaurantOpen: boolean;
  minimumOrderEgp: number;
  lines: PreparedCartLine[];
  issues: PreparedCartIssue[];
  /** Display subtotal at current prices. Excludes delivery, promo and fees. */
  subtotalEgp: number;
}

/**
 * One cart line as it is stored on the SERVER (mig 168).
 *
 * Identity only, deliberately: no price field exists here because none exists in
 * the table. A price the client could persist and have trusted on restore would
 * be a self-service discount, so restore goes back through `prepare_cart` for
 * live prices. See the migration header for the full rationale.
 */
export interface ServerCartLine {
  itemId: string;
  quantity: number;
  modifierOptionIds: string[];
  modifierQuantities?: Record<string, number>;
  notes?: string;
}

/** The caller's stored cart, as returned by a server-cart read. */
export interface ServerCart {
  restaurantId: string | null;
  lines: ServerCartLine[];
  kitchenNotes?: string;
  /** Undefined when a legacy cart writer could not confirm the order-wide selection. */
  aggregateAllergens?: AllergyKey[];
  /**
   * Optimistic-concurrency token. Echo it back on the next write; a mismatch
   * means another device wrote first and the app must ask which cart to keep.
   */
  version: number;
  updatedAt: string;
  /**
   * TTL horizon. The server does NOT enforce this on read — a cart just past
   * expiry is still offered, flagged stale, rather than silently lost.
   */
  expiresAt: string;
}

/** Result of a server-cart write. `conflict` means nothing was written. */
export type ServerCartWrite =
  | { ok: true; version: number; updatedAt: string; expiresAt: string }
  | { ok: false; conflict: true };

export type OrderStatus =
  | 'placed'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'picked_up'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  | 'rejected';

export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded';

export type MessageSenderRole = 'customer' | 'driver' | 'merchant_staff' | 'admin';

export interface OrderMessage {
  id: string;
  orderId: string;
  senderId: string;
  senderRole: MessageSenderRole;
  body: string;
  createdAt: number;
  readAt: number | null;
}

export interface Rider {
  id: string;
  name: string;
  photo: string;
  plate: string;
  vehicle: 'scooter' | 'motorbike' | 'bicycle' | 'car';
  rating: number;
  /** Driver phone for the call/message buttons. Filled by the rider_snapshot
   *  RPC (mig 027); optional because legacy/empty snapshots may omit it. */
  phone?: string;
}

export interface OrderStatusEntry {
  status: OrderStatus;
  at: number;
  note?: string;
}

export type OrderRecoveryStage = 'restaurant_confirmation' | 'kitchen_progress' | 'driver_assignment';

export type OrderSyncStatus = 'live' | 'polling' | 'offline' | 'unavailable';

export interface Order {
  id: string;
  /** Current kitchen proposal held by the order authority. */
  itemRecoveryId?: string | null;
  /**
   * The vertical this order was placed in, SNAPSHOTTED server-side at placement
   * (mig 157). Not a live join: reassigning a merchant must not rewrite the
   * history of orders already placed.
   */
  verticalId: VerticalId;
  shortCode: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  addressId: string;
  addressSnapshot: Address;
  items: CartItem[];
  subtotalEgp: number;
  deliveryFeeEgp: number;
  taxEgp: number;
  /** Platform service fee, round(subtotal * service_fee_pct / 100) (mig 096).
   *  0 for orders placed while the fee is dark (service_fee_pct=0). */
  serviceFeeEgp: number;
  /** Flat small-order fee charged in place of the min-order block when
   *  small_order_fee_mode='fee' (mig 096). 0 in the default 'block' mode. */
  smallOrderFeeEgp: number;
  tipEgp: number;
  /** Promo discount already subtracted from totalEgp (0/absent when no promo). */
  discountEgp?: number;
  /** Normalized promo code that produced discountEgp. */
  promoCode?: string;
  totalEgp: number;
  paymentMethodKind: PaymentMethodKind;
  paymentLabel: string;
  /** Server-side settlement state. Card orders stay 'pending' until the Paymob webhook flips them. */
  paymentStatus?: PaymentStatus;
  status: OrderStatus;
  history: OrderStatusEntry[];
  placedAt: number;
  deliveredAt?: number;
  etaAt: number;
  slaMinutes: number;
  /** Customer contact phone captured at checkout; the driver calls this. */
  customerPhone?: string;
  rider?: Rider;
  ratingFood?: number;
  ratingDelivery?: number;
  ratingComment?: string;
  kitchenNotes?: string;
  aggregateAllergens?: AllergyKey[];
  /** Driver-facing handoff instruction (separate from kitchenNotes, which is prep-facing). */
  dropoffPreference?: DropoffPreference;
  /** Optional free-text elaboration on dropoffPreference (e.g. gate code). */
  dropoffNote?: string;
  scheduledFor?: number;
}

export interface SavedOrder {
  id: string;
  restaurantId: string;
  restaurantName: string;
  name: string;
  items: CartItem[];
  createdAt: string;
  /**
   * Can this preset still be ordered?
   *
   * False when the merchant's vertical is no longer visible to this customer
   * (mig 163). Such a row arrives REDACTED — empty `name`, empty `items`,
   * empty `restaurantName` — because listing it in full would disclose the
   * merchant and the basket contents of a hidden vertical before any tap.
   *
   * The row is still returned so the customer can DELETE it: Postgres applies
   * the SELECT policy when locating rows for DELETE, so a fully concealed row
   * would be undeletable and would permanently consume one of the five slots.
   * Render it as unavailable-and-removable, never as an ordinary preset.
   */
  isAvailable: boolean;
}

/**
 * Anonymized public review of a restaurant (sourced from order ratings).
 * The reviewer is a masked display name ("Ahmed K." / "Guest") — never an id.
 */
export interface Review {
  ratingFood: number;
  ratingDelivery: number;
  comment?: string;
  reviewer: string;
  reviewedAt: number;
}

export interface User {
  id: string;
  phone: string;
  displayName: string;
  /** null explicitly clears a saved email. An omitted field leaves it unchanged. */
  email?: string | null;
  defaultAddressId?: string;
  defaultPaymentMethodId?: string;
  preferredCurrency: 'EGP' | 'EUR' | 'USD' | 'GBP' | 'RUB';
  locale: 'en' | 'ar' | 'ru' | 'it' | 'de';
  allergyProfile?: AllergyKey[];
  /** ToS version this user last accepted in-app; null/undefined = never accepted. */
  termsAcceptedVersion?: string;
  createdAt: number;
}

export type RewardsTier = 'bronze' | 'silver' | 'gold';

export interface RewardsStatus {
  tier: RewardsTier;
  pointsBalance: number;
  pointsRolling12mo: number;
}

export interface RewardsHistoryEntry {
  id: string;
  deltaPoints: number;
  reason: 'order_earn' | 'redeem' | 'clawback' | 'tier_bonus';
  refOrderId: string | null;
  createdAt: number;
}

/**
 * Notification consent (mig 138). `marketing` is opt-IN — it is false until the
 * customer turns it on, and the server enforces that in send_push_campaign, not
 * the client. Quiet hours are local-clock hours (0-23) in `timezone` and
 * suppress marketing only; order updates are never delayed.
 */
export interface NotificationPrefs {
  transactional: boolean;
  marketing: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  timezone: string;
}

/**
 * A saved dish (mig 139). Deliberately carries the item's CURRENT availability
 * and its restaurant's open/active state rather than filtering them out: a save
 * that silently disappears reads as a bug, and "it's back" is the main reason
 * to keep a list like this.
 */
export interface SavedItem {
  menuItemId: string;
  restaurantId: string;
  name: string;
  description: string;
  priceEgp: number;
  image: string;
  isAvailable: boolean;
  restaurantName: string;
  restaurantIsOpen: boolean | null;
  restaurantIsActive: boolean;
  savedAt: number;
}

/** Omitted fields are left unchanged, so one toggle never clobbers another. */
export interface NotificationPrefsPatch {
  transactional?: boolean;
  marketing?: boolean;
  quietHoursStart?: number;
  quietHoursEnd?: number;
  timezone?: string;
  clearQuietHours?: boolean;
}

/**
 * One row in the notification inbox (Package 03 Slice H).
 *
 * `event` rather than body text is deliberate: ordinary events store no copy
 * server-side (mig 171 keeps custom_* for campaigns only) and localize at dispatch,
 * so the client localizes with the SAME table the push used. That is what stops the
 * inbox drifting from the words the notification actually showed.
 */
export interface InboxMessage {
  id: string;
  event: string;
  category: 'operational' | 'marketing';
  orderId?: string;
  route?: string;
  vertical?: string;
  /** Campaign copy overrides the event's localized copy, when present. */
  customTitle?: string;
  customBody?: string;
  queuedAt: string;
  /** When the PUSH was tapped (attribution). Distinct from readAt. */
  openedAt?: string;
  /** When the customer read it IN THE INBOX. Undefined = unread. */
  readAt?: string;
}

// ---------------------------------------------------------------------------
// Display FX (Package 05 Slice B)
// ---------------------------------------------------------------------------

/** One active server rate. Display metadata only — pricing never touches it. */
export interface ServerFxRate {
  quoteCurrency: string;
  /** EGP per 1 unit of the quote currency. */
  rate: number;
  source: string;
  effectiveAt: string;
  /** Server-computed: past stale_after. A stale rate must be LABELED stale. */
  stale: boolean;
}

export interface FxRepository {
  currentRates(): Promise<ServerFxRate[]>;
}

// ---------------------------------------------------------------------------
// Acquisition attribution (Package 05 Slice D)
// ---------------------------------------------------------------------------

export interface AcquisitionTouchInput {
  installId: string;
  source: string;
  campaign: string | null;
  partnerCode: string | null;
  deepLink: string | null;
}

export interface AcquisitionRepository {
  /** Fire-and-forget: server degrades junk to 'unknown', drops unlisted partner codes. */
  recordTouch(t: AcquisitionTouchInput): Promise<void>;
  /** Binds this install's anonymous touches to the signed-in user. */
  claim(installId: string): Promise<void>;
}
