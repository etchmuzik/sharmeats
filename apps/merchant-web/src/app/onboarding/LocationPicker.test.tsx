import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MapPoint } from '@/lib/mapLocation';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { LocationPicker } from './LocationPicker';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ functions: { invoke } }) }));

const seen = vi.fn();
const start = { lat: 27.9, lng: 34.3 };
function Harness({ initial = null }: { initial?: MapPoint | null }) {
  const [value, setValue] = useState<MapPoint | null>(initial);
  return <MerchantLanguageProvider><LocationPicker start={start} value={value} onChange={(p) => { seen(p); setValue(p); }} /></MerchantLanguageProvider>;
}
type Locate = (ok: PositionCallback, no: PositionErrorCallback, options?: PositionOptions) => void;
const phone = (locate?: Locate) => Object.defineProperty(window.navigator, 'geolocation', {
  configurable: true, value: locate && { getCurrentPosition: locate },
});
const fix = (latitude: number, longitude: number, accuracy: number) => ({ coords: { latitude, longitude, accuracy } }) as GeolocationPosition;
const paste = (value: string) => {
  fireEvent.change(screen.getByLabelText('Or paste a Google Maps link'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
};
/** jsdom fetches no pictures, so say that the map's tiles arrived. */
const drawMap = () => screen.getByTestId('pin-map').querySelectorAll('img').forEach(tile => fireEvent.load(tile));
const useLocation = () => fireEvent.click(screen.getByRole('button', { name: /use my location/ }));

beforeEach(() => { localStorage.clear(); invoke.mockReset(); seen.mockReset(); });
afterEach(() => { Reflect.deleteProperty(window.navigator, 'geolocation'); });

it('never takes the starting map position as the answer until the owner says so', () => {
  render(<Harness />);
  drawMap();
  fireEvent.click(screen.getByRole('button', { name: 'Put the pin here' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Drag the map until the pin is on your restaurant first');
  expect(seen).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId('pin-map'), { key: 'ArrowRight' });
  expect(seen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Put the pin here' }));
  expect(seen).toHaveBeenCalledTimes(1);
  expect(seen.mock.calls[0][0].lng).toBeGreaterThan(start.lng);
  expect(screen.getByText(/Pin set/)).toBeVisible();
  // Setting the pin zooms in, so new tiles have to arrive before it can move again.
  drawMap();
  fireEvent.keyDown(screen.getByTestId('pin-map'), { key: 'ArrowDown' });
  expect(seen.mock.lastCall?.[0].lat).toBeLessThan(start.lat);
});

it('sets the pin from a good phone fix and asks the owner to confirm a rough one', () => {
  phone((ok) => ok(fix(27.915817, 34.32995, 12)));
  const { unmount } = render(<Harness />);
  useLocation();
  expect(seen).toHaveBeenLastCalledWith({ lat: 27.915817, lng: 34.32995 });
  unmount();
  phone((ok) => ok(fix(27.915817, 34.32995, 2500)));
  render(<Harness />);
  useLocation();
  expect(seen).toHaveBeenLastCalledWith(null);
  expect(screen.getByText(/This is close/)).toBeVisible();
  drawMap();
  fireEvent.click(screen.getByRole('button', { name: 'Put the pin here' }));
  expect(seen.mock.lastCall?.[0].lat).toBeCloseTo(27.915817, 4);
});

it('explains a blocked location, tries again when it times out, and handles no location at all', () => {
  phone((_ok, no) => no({ code: 1 } as GeolocationPositionError));
  const { unmount } = render(<Harness />);
  useLocation();
  expect(screen.getByRole('alert')).toHaveTextContent('not sharing its location');
  unmount();
  const locate = vi.fn<Locate>((ok, no, options) =>
    options?.enableHighAccuracy ? no({ code: 3 } as GeolocationPositionError) : ok(fix(27.915817, 34.32995, 40)));
  phone(locate);
  const second = render(<Harness />);
  useLocation();
  expect(locate).toHaveBeenCalledTimes(2);
  expect(seen).toHaveBeenLastCalledWith({ lat: 27.915817, lng: 34.32995 });
  second.unmount();
  phone();
  render(<Harness />);
  useLocation();
  expect(screen.getByRole('alert')).toHaveTextContent('cannot share your location');
});

it('refuses a spot outside Sharm and leaves an earlier pin alone', () => {
  render(<Harness initial={{ lat: 27.92, lng: 34.33 }} />);
  paste('30.0444, 31.2357');
  expect(screen.getByRole('alert')).toHaveTextContent('outside Sharm');
  expect(seen).not.toHaveBeenCalled();
  expect(screen.getByText(/Pin set/)).toBeVisible();
});

it('opens a short Google link', async () => {
  invoke.mockResolvedValueOnce({ data: { url: 'https://www.google.com/maps/place/X/data=!3d27.915817!4d34.32995' }, error: null });
  render(<Harness />);
  paste('Fish Grill https://maps.app.goo.gl/AbC123');
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith({ lat: 27.915817, lng: 34.32995 }));
  expect(invoke).toHaveBeenCalledWith('find-place', { body: { link: 'https://maps.app.goo.gl/AbC123' } });
});

it('says what to do when a link has no point or the words are not a link', async () => {
  invoke.mockResolvedValueOnce({ data: { url: 'https://www.google.com/maps/place/Fish+Grill/data=!4m2' }, error: null })
    .mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
  render(<Harness />);
  for (let i = 0; i < 2; i++) {
    paste(`https://maps.app.goo.gl/AbC12${i}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('does not show an exact spot');
  }
  paste('12 King Street');
  expect(screen.getByRole('alert')).toHaveTextContent('not a Google Maps link');
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(seen).not.toHaveBeenCalled();
});

it('never puts or moves a pin on a map that is not showing', () => {
  const { container, unmount } = render(<Harness />);
  container.querySelectorAll('img').forEach(tile => fireEvent.error(tile));
  fireEvent.keyDown(screen.getByTestId('pin-map'), { key: 'ArrowRight' });
  fireEvent.click(screen.getByRole('button', { name: 'Put the pin here' }));
  expect(screen.getByRole('alert')).toHaveTextContent('map picture is not showing');
  expect(seen).not.toHaveBeenCalled();
  unmount();
  render(<Harness initial={{ lat: 27.92, lng: 34.33 }} />);
  fireEvent.keyDown(screen.getByTestId('pin-map'), { key: 'ArrowRight' });
  expect(seen).not.toHaveBeenCalled();
});

it('says so when the map picture cannot load, and can load it again', () => {
  const { container } = render(<Harness />);
  container.querySelectorAll('img').forEach(tile => fireEvent.error(tile));
  expect(screen.getByText(/map picture did not load/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Load the map again' }));
  expect(screen.queryByText(/map picture did not load/)).toBeNull();
});
