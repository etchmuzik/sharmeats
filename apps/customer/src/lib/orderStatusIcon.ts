import type { IconName } from '../components/Icon';
import type { OrderStatus } from '../data/types';

export const orderStatusIcon = {
  placed: 'orderReceipt',
  accepted: 'verified',
  preparing: 'chef',
  ready: 'mealReady',
  picked_up: 'scooter',
  out_for_delivery: 'deliveryRoute',
  delivered: 'delivered',
  cancelled: 'cancel',
  rejected: 'cancel',
} as const satisfies Record<OrderStatus, IconName>;
