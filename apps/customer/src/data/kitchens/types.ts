export type ProviderStatus = 'pending' | 'approved' | 'rejected';
export type BookingStatus = 'requested' | 'quoted' | 'confirmed' | 'declined' | 'cancelled' | 'completed';

export interface KitchenProvider {
  id: string;
  name: string;
  area: string;
  bio: string;
  offers_meals: boolean;
  offers_chef: boolean;
  status: ProviderStatus;
}
export type KitchenApplication = Omit<KitchenProvider, 'id' | 'status'>;
export interface MealBatch {
  id: string;
  provider_id: string;
  title: string;
  description: string;
  allergens: string;
  price_egp: number;
  portions_left: number;
  max_per_customer: number;
  customer_remaining: number;
  closed: boolean;
  cutoff_at: string;
  ready_at: string;
}
export interface NewBatch extends Omit<MealBatch, 'id' | 'provider_id' | 'portions_left' | 'customer_remaining' | 'closed'> {
  request_id: string;
  portions: number;
}
export interface MealRequest {
  request_id: string;
  batch_id: string;
  quantity: number;
  location: string;
  contact_phone: string;
  details: string;
}
export interface ChefRequest {
  request_id: string;
  provider_id: string;
  service_at: string;
  hours: number;
  guests: number;
  location: string;
  contact_phone: string;
  details: string;
}
export interface KitchenBooking {
  id: string;
  provider_id: string;
  provider_name: string;
  kind: 'meal' | 'chef';
  title: string;
  status: BookingStatus;
  service_at: string;
  hours: number | null;
  guests: number | null;
  quantity: number | null;
  location: string;
  details: string;
  total_egp: number | null;
  quote_details: string | null;
}
/** Only the owning provider's workspace returns the active contact. */
export interface ProviderBooking extends KitchenBooking {
  contact_phone: string | null;
}
export type BookingAction = 'confirm_meal' | 'decline' | 'quote' | 'accept_quote' | 'cancel' | 'complete';
