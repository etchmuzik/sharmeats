'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { type MapPoint, SHARM_CENTRE, inSharm, placeNameInLink, readMapInput } from '@/lib/mapLocation';
import { useMerchantLanguage } from '../MerchantLanguage';
import { MapPin } from './MapPin';

interface Place extends MapPoint { label: string }

const AREA_ZOOM = 15;
const STREET_ZOOM = 17;
/** A phone fix wider than this lands on the wrong street, so the owner confirms it. */
const GOOD_FIX_METRES = 150;

/**
 * Where the restaurant is, in whichever way the owner finds easiest: this
 * phone's location, a search, a Google Maps link or dragging the map.
 *
 * `value` is set only by an exact point or by the owner pressing "Put the pin
 * here". The map's starting position is never taken as the answer.
 */
export function LocationPicker({ value, onChange, start }: {
  value: MapPoint | null;
  onChange: (point: MapPoint | null) => void;
  start?: MapPoint | null;
}) {
  const { text, language } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [centre, setCentre] = useState<MapPoint>(value ?? start ?? SHARM_CENTRE);
  const [zoom, setZoom] = useState(value ? STREET_ZOOM : AREA_ZOOM);
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  const [busy, setBusy] = useState<'locating' | 'finding' | null>(null);
  const [note, setNote] = useState<{ tone: 'info' | 'problem'; copy: [string, string] } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // A saved draft or a newly chosen area moves the map; the owner's own pin wins.
  const pinned = useRef(value);
  useEffect(() => {
    pinned.current = value;
    if (value) setCentre(value);
  }, [value]);
  useEffect(() => { if (start && !pinned.current) setCentre(start); }, [start]);

  const problem = (en: string, ar: string) => setNote({ tone: 'problem', copy: [en, ar] });

  function show(point: MapPoint, exact: boolean) {
    setPlaces([]);
    if (!inSharm(point)) {
      problem('That spot is outside Sharm el-Sheikh. Find the restaurant on the map below instead.',
        'هذا الموقع خارج شرم الشيخ. حدّد مكان المطعم على الخريطة بالأسفل.');
      return;
    }
    setCentre(point);
    setZoom(STREET_ZOOM);
    if (exact) {
      setNote(null);
      onChange(point);
    } else {
      onChange(null);
      setNote({ tone: 'info', copy: ['This is close. Drag the map until the pin is on your door, then press “Put the pin here”.',
        'هذا المكان قريب. اسحب الخريطة حتى يصبح الدبوس على باب المطعم ثم اضغط «ضع الدبوس هنا».'] });
    }
  }

  function locate(precise = true) {
    if (!navigator.geolocation) {
      problem('This browser cannot share your location. Search, paste a Google Maps link or drag the map instead.',
        'هذا المتصفح لا يشارك الموقع. ابحث أو الصق رابط خرائط جوجل أو اسحب الخريطة.');
      return;
    }
    setBusy('locating');
    setNote(null);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!alive.current) return;
        setBusy(null);
        show({ lat: Number(coords.latitude.toFixed(6)), lng: Number(coords.longitude.toFixed(6)) },
          !(coords.accuracy > GOOD_FIX_METRES));
      },
      (error) => {
        if (!alive.current) return;
        // Indoors a precise fix often times out; the network position still helps.
        if (precise && error.code !== 1) { locate(false); return; }
        setBusy(null);
        if (error.code === 1) {
          problem('Location is blocked for this site on your phone. Search, paste a Google Maps link or drag the map instead.',
            'الموقع محظور لهذا الموقع الإلكتروني على هاتفك. ابحث أو الصق رابط خرائط جوجل أو اسحب الخريطة.');
        } else {
          problem('Your phone could not find its location. Search, paste a Google Maps link or drag the map instead.',
            'تعذّر على هاتفك تحديد الموقع. ابحث أو الصق رابط خرائط جوجل أو اسحب الخريطة.');
        }
      },
      precise ? { enableHighAccuracy: true, timeout: 10000 } : { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  }

  async function ask(body: Record<string, string>): Promise<{ url?: string; places?: Place[] } | null> {
    try {
      const { data, error } = await supabase.functions.invoke('find-place', { body });
      return error ? null : data;
    } catch {
      return null;
    }
  }

  async function find() {
    let input = readMapInput(query);
    if (!input || busy) return;
    setPlaces([]);
    setNote(null);
    if (input.kind === 'point') { show(input.point, input.exact); return; }
    setBusy('finding');
    let search = input.kind === 'text' ? input.query : null;
    let fromLink = false;
    if (input.kind === 'link') {
      fromLink = true;
      const url = (await ask({ link: input.url }))?.url ?? input.url;
      input = readMapInput(url);
      if (input?.kind === 'point') {
        if (alive.current) { setBusy(null); show(input.point, input.exact); }
        return;
      }
      search = placeNameInLink(url);
    }
    const answer = search ? await ask({ query: search, language }) : null;
    if (!alive.current) return;
    setBusy(null);
    if (answer?.places?.length) { setPlaces(answer.places); return; }
    if (fromLink) {
      problem('That link does not show an exact spot. Drag the map until the pin is on your restaurant.',
        'هذا الرابط لا يوضّح المكان بدقة. اسحب الخريطة حتى يصبح الدبوس على مطعمك.');
    } else if (search && !answer) {
      problem('Search is not working right now. Drag the map to your restaurant instead.', 'البحث لا يعمل الآن. اسحب الخريطة إلى مكان المطعم.');
    } else {
      problem('Nothing in Sharm matches that. Try a nearby street, hotel or landmark, or drag the map.',
        'لا توجد نتيجة في شرم الشيخ. جرّب شارعًا أو فندقًا أو معلمًا قريبًا، أو اسحب الخريطة.');
    }
  }

  function move(next: MapPoint) {
    setCentre(next);
    if (value) onChange(inSharm(next) ? next : null);
  }

  return (
    <div className="flex flex-col gap-3">
      <button type="button" className="min-h-12 rounded-xl border border-accent px-4 py-3 font-semibold text-accent disabled:opacity-50"
        onClick={() => locate()} disabled={busy !== null}>
        {busy === 'locating' ? text('Finding you…', 'جارٍ تحديد موقعك…') : text('I am at the restaurant: use my location', 'أنا في المطعم: استخدم موقعي')}
      </button>

      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void find(); }}>
        <label htmlFor="find-place" className="text-sm font-medium text-ink2">
          {text('Or search, or paste a Google Maps link', 'أو ابحث، أو الصق رابط خرائط جوجل')}
        </label>
        <div className="flex gap-2">
          <input id="find-place" type="text" enterKeyHint="search" autoComplete="off" dir="auto" maxLength={2000}
            className="min-w-0 flex-1 rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
            placeholder={text('Street, hotel or link', 'شارع أو فندق أو رابط')} value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit" disabled={!query.trim() || busy !== null}
            className="shrink-0 rounded-xl border border-line px-4 py-3 font-semibold text-ink disabled:opacity-50">
            {busy === 'finding' ? text('Finding…', 'جارٍ البحث…') : text('Find', 'بحث')}
          </button>
        </div>
      </form>

      {places.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label={text('Places found', 'أماكن مطابقة')}>
          {places.map(place => (
            <li key={`${place.lat},${place.lng},${place.label}`}>
              <button type="button" dir="auto" className="w-full rounded-xl border border-line px-4 py-3 text-start text-sm text-ink hover:border-accent"
                onClick={() => show(place, false)}>{place.label}</button>
            </li>
          ))}
        </ul>
      )}

      {note && (
        <p role={note.tone === 'problem' ? 'alert' : 'status'}
          className={`rounded-lg px-3 py-2 text-sm ${note.tone === 'problem' ? 'bg-redsoft text-red' : 'bg-bgsoft text-ink'}`}>
          {text(...note.copy)}
        </p>
      )}

      <MapPin centre={centre} zoom={zoom} placed={value !== null} onMove={move} onZoom={setZoom} />

      {value ? (
        <p role="status" className="rounded-lg bg-greensoft px-3 py-2 text-sm font-semibold text-green">
          {text('Pin set. Drag the map if it is not on your door.', 'تم وضع الدبوس. اسحب الخريطة إذا لم يكن على باب المطعم.')}
        </p>
      ) : (
        <button type="button" className="min-h-12 rounded-xl border border-ink px-4 py-3 font-semibold text-ink"
          onClick={() => show(centre, true)}>
          {text('Put the pin here', 'ضع الدبوس هنا')}
        </button>
      )}
    </div>
  );
}
