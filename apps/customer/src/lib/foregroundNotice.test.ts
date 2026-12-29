import { describe, expect, it } from 'vitest';
import { foregroundNotice } from './foregroundNotice';

describe('foreground order progress', () => {
  it.each(['order_accepted', 'driver_assigned', 'order_ready', 'order_picked_up'])('keeps %s quiet in the notification list', event => {
    expect(foregroundNotice(event)).toMatchObject({ shouldShowList: true, shouldShowBanner: false, shouldPlaySound: false });
  });
  it.each(['kitchen_requested', 'kitchen_quoted', 'order_item_decision', 'customer_handoff_request', 'notification_test'])('calls attention to %s', event => {
    expect(foregroundNotice(event)).toMatchObject({ shouldShowBanner: true, shouldPlaySound: true });
  });
  it.each(['order_out_for_delivery', 'order_cancelled', 'order_refunded', 'new_message', 'campaign', undefined])('keeps %s visible without a reply sound', event => {
    expect(foregroundNotice(event)).toMatchObject({ shouldShowBanner: true, shouldPlaySound: false });
  });
});
