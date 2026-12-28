import { Redirect } from 'expo-router';

// Map the fixed notification destination to the existing My requests tab.
// Do not forward any notification-provided parameters to the screen.
export default function KitchenBookings() {
  return <Redirect href={{ pathname: '/kitchens', params: { view: 'bookings' } }} />;
}
