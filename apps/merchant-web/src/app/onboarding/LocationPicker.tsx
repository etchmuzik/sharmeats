'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { type MapPoint, SHARM_CENTRE, inSharm, readMapInput, tileAt } from '@/lib/mapLocation';
import { useMerchantLanguage } from '../MerchantLanguage';
import { MapPin } from './MapPin';

const AREA_ZOOM = 15;
const STREET_ZOOM = 17;
/** A phone fix wider than this lands on the wrong street, so the owner confirms it. */
const GOOD_FIX_METRES = 150;

/**
 * Where the restaurant is, in whichever way the owner finds easiest: this
 * phone's location, a Google Maps link or dragging the map.
 *
 * `value` is set only by an exact point or by the owner pressing "Put the pin
 * here" on a map picture that is showing and that they moved themselves. The
 * map's starting position is never taken as the answer.
 */
export function LocationPicker({ value, onChange, start }: {
  value: MapPoint | null;
  onChange: (point: MapPoint | null) => void;
  start?: MapPoint | null;
}) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [centre, setCentre] = useState<MapPoint>(value ?? start ?? SHARM_CENTRE);
  const [zoom, setZoom] = useState(value ? STREET_ZOOM : AREA_ZOOM);
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(new Set());
  /** True once the map shows a spot the owner chose, not the middle of an area. */
  const [chosen, setChosen] = useState(value !== null);
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState<'locating' | 'opening' | null>(null);
  const [note, setNote] = useState<{ tone: 'info' | 'problem'; copy: [string, string] } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // A saved draft or a newly chosen area moves the map; the owner's own pin wins.
  const pinned = useRef(value);
  useEffect(() => {
    pinned.current = value;
    if (value) setCentre(value);
  }, [value]);
  useEffect(() => { if (start && !pinned.current) { setCentre(start); setChosen(false); } }, [start]);

  const problem = (en: string, ar: string) => setNote({ tone: 'problem', copy: [en, ar] });

  function show(point: MapPoint, exact: boolean) {
    if (!inSharm(point)) {
      problem('That spot is outside Sharm el-Sheikh. Find the restaurant on the map below instead.',
        'هذا الموقع خارج شرم الشيخ. حدّد مكان المطعم على الخريطة بالأسفل.');
      return;
    }
    setCentre(point);
    setChosen(true);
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
      problem('This browser cannot share your location. Paste a Google Maps link or drag the map instead.',
        'هذا المتصفح لا يشارك الموقع. الصق رابط خرائط جوجل أو اسحب الخريطة.');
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
          problem('Your phone is not sharing its location with this page. Paste a Google Maps link or drag the map instead.',
            'هاتفك يمنع هذه الصفحة من معرفة موقعك. الصق رابط خرائط جوجل أو اسحب الخريطة.');
        } else {
          problem('Your phone could not find its location. Paste a Google Maps link or drag the map instead.',
            'تعذّر على هاتفك تحديد الموقع. الصق رابط خرائط جوجل أو اسحب الخريطة.');
        }
      },
      precise ? { enableHighAccuracy: true, timeout: 10000 } : { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  }

  /** Google's short links can only be opened on the server. */
  async function openLink(link: string): Promise<string | null> {
    try {
      const { data, error } = await supabase.functions.invoke('find-place', { body: { link } });
      return error ? null : (data as { url?: string } | null)?.url ?? null;
    } catch {
      return null;
    }
  }

  async function go() {
    let input = readMapInput(pasted);
    if (!input || busy) return;
    setNote(null);
    if (input.kind === 'link') {
      setBusy('opening');
      const url = await openLink(input.url);
      if (!alive.current) return;
      setBusy(null);
      if (url) input = readMapInput(url);
    }
    if (input?.kind === 'point') {
      show(input.point, input.exact);
    } else if (input?.kind === 'link') {
      problem('That link does not show an exact spot. Drag the map until the pin is on your restaurant.',
        'هذا الرابط لا يوضّح المكان بدقة. اسحب الخريطة حتى يصبح الدبوس على مطعمك.');
    } else {
      problem('That is not a Google Maps link. Write addresses in the Address box, and drag the map to your restaurant.',
        'هذا ليس رابط خرائط جوجل. اكتب العنوان في خانة العنوان، واسحب الخريطة إلى مطعمك.');
    }
  }

  function drew(tile: string, ok: boolean) {
    setDrawn(old => {
      if (old.has(tile) === ok) return old;
      const next = new Set(old);
      if (ok) next.add(tile); else next.delete(tile);
      return next;
    });
  }

  /** Moving a map that is not showing would move the pin blind, so it does nothing. */
  function move(next: MapPoint) {
    if (!drawn.has(tileAt(centre, zoom))) return;
    setCentre(next);
    setChosen(true);
    if (value) onChange(inSharm(next) && drawn.has(tileAt(next, zoom)) ? next : null);
  }

  function placeHere() {
    if (!drawn.has(tileAt(centre, zoom))) {
      problem('The map picture is not showing, so the pin cannot go here. Use your location or paste a link, or write the address and add the pin later.',
        'صورة الخريطة لا تظهر، فلا يمكن وضع الدبوس هنا. استخدم موقعك أو الصق رابطًا، أو اكتب العنوان وأضف الدبوس لاحقًا.');
    } else if (!chosen) {
      problem('Drag the map until the pin is on your restaurant first.', 'اسحب الخريطة أولًا حتى يصبح الدبوس على مطعمك.');
    } else {
      show(centre, true);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <button type="button" className="min-h-12 rounded-xl border border-accent px-4 py-3 font-semibold text-accent disabled:opacity-50"
        onClick={() => locate()} disabled={busy !== null}>
        {busy === 'locating' ? text('Finding you…', 'جارٍ تحديد موقعك…') : text('I am at the restaurant: use my location', 'أنا في المطعم: استخدم موقعي')}
      </button>

      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <label htmlFor="map-link" className="text-sm font-medium text-ink2">
          {text('Or paste a Google Maps link', 'أو الصق رابط خرائط جوجل')}
        </label>
        <div className="flex gap-2">
          <input id="map-link" aria-describedby="map-link-help" type="text" enterKeyHint="go" autoComplete="off" dir="auto" maxLength={2000}
            className="min-w-0 flex-1 rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
            placeholder="https://maps.app.goo.gl/…" value={pasted} onChange={(e) => setPasted(e.target.value)} />
          <button type="submit" disabled={!pasted.trim() || busy !== null}
            className="shrink-0 rounded-xl border border-line px-4 py-3 font-semibold text-ink disabled:opacity-50">
            {busy === 'opening' ? text('Opening…', 'جارٍ الفتح…') : text('Show', 'عرض')}
          </button>
        </div>
        <p id="map-link-help" className="text-xs text-ink2">
          {text('In Google Maps: open your restaurant, tap Share, then Copy link.', 'في خرائط جوجل: افتح مطعمك ثم «مشاركة» ثم «نسخ الرابط».')}
        </p>
      </form>

      {note && (
        <p role={note.tone === 'problem' ? 'alert' : 'status'}
          className={`rounded-lg px-3 py-2 text-sm ${note.tone === 'problem' ? 'bg-redsoft text-red' : 'bg-bgsoft text-ink'}`}>
          {text(...note.copy)}
        </p>
      )}

      <MapPin centre={centre} zoom={zoom} placed={value !== null} drawn={drawn} onDrawn={drew} onMove={move} onZoom={setZoom} />

      {value ? (
        <p role="status" className="rounded-lg bg-greensoft px-3 py-2 text-sm font-semibold text-green">
          {text('Pin set. Drag the map if it is not on your door.', 'تم وضع الدبوس. اسحب الخريطة إذا لم يكن على باب المطعم.')}
        </p>
      ) : (
        <button type="button" className="min-h-12 rounded-xl border border-ink px-4 py-3 font-semibold text-ink"
          onClick={placeHere}>
          {text('Put the pin here', 'ضع الدبوس هنا')}
        </button>
      )}
    </div>
  );
}
