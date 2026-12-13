/** Order shape the merchant dashboard reads (subset of the orders table). */
export interface MerchantOrder {
  id: string;
  short_code: string;
  restaurant_id: string;
  status: OrderStatus;
  payment_method: 'card' | 'cash_on_delivery';
  payment_status: 'pending' | 'paid' | 'failed' | 'refunded';
  fulfillment_type: 'platform' | 'self_delivery';
  subtotal_egp: number;
  delivery_fee_egp: number;
  total_egp: number;
  item_recovery_id?: string | null;
  handoff_issue_id?: string | null;
  address_snapshot: AddressSnapshot | null;
  aggregate_allergens?: string[] | null;
  items: OrderItemSnapshot[];
  kitchen_notes: string | null;
  scheduled_for: string | null;
  sla_minutes?: number | null;
  kitchen_start_at?: string | null;
  kitchen_ready_by?: string | null;
  placed_at: string;
  eta_at: string;
}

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

export interface AddressSnapshot {
  kind: 'hotel' | 'street' | 'beach_pin';
  label?: string;
  hotel_name?: string | null;
  room_number?: string | null;
  street_text?: string | null;
  beach_name?: string | null;
  hotelName?: string;
  roomNumber?: string;
  handoff?: string;
  streetText?: string;
  building?: string;
  apartment?: string;
  landmark?: string;
  beachName?: string;
}

export interface OrderItemSnapshot {
  itemId?: string;
  name: string;
  quantity: number;
  basePriceEgp: number;
  lineTotalEgp?: number;
  modifierChoices?: { modifierName?: string; optionName?: string; priceDeltaEgp?: number }[];
  notes?: string;
}

export interface MerchantContext {
  restaurantId: string;
  restaurantName: string;
  isOpen: boolean;
  isActive?: boolean;
  staffRole: string;
}

// Menu editor types — mirrored from admin-web (menu/MenuManager port, Task 8)
export const ITEM_FLAGS = [
  'vegetarian', 'vegan', 'contains_pork', 'contains_alcohol',
  'contains_nuts', 'spicy', 'glutenfree',
] as const;
export type ItemFlag = (typeof ITEM_FLAGS)[number];

export interface MenuSection {
  id: string;
  restaurant_id: string;
  name: string;
  sort_order: number;
}

export interface MenuItem {
  id: string;
  restaurant_id: string;
  section_id: string;
  name: string;
  description: string;
  price_egp: number;
  image: string;
  flags: ItemFlag[];
  is_available: boolean;
  restock_at?: string | null;
  sort_order: number;
}
