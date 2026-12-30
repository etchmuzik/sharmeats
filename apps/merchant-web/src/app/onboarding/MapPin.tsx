'use client';

import { useEffect, useRef, useState } from 'react';
import { type MapPoint, project, tileAt, tilesFor, unproject } from '@/lib/mapLocation';
import { useMerchantLanguage } from '../MerchantLanguage';

const HEIGHT = 280;
const MIN_ZOOM = 11;
const MAX_ZOOM = 19;
const control = 'flex h-11 w-11 items-center justify-center rounded-lg border border-line bg-white text-xl font-bold text-ink shadow-sm disabled:opacity-40';

/**
 * A street map that moves under a fixed pin, which is easier to place with a
 * thumb than a pin that hides under it. Plain OpenStreetMap tiles, no library.
 */
export function MapPin({ centre, zoom, placed, drawn, onDrawn, onMove, onZoom }: {
  centre: MapPoint; zoom: number; placed: boolean;
  /** Tiles whose picture is on screen: without one under the pin, the owner cannot see where it is. */
  drawn: ReadonlySet<string>; onDrawn: (tile: string, ok: boolean) => void;
  onMove: (centre: MapPoint) => void; onZoom: (zoom: number) => void;
}) {
  const { text, language, direction } = useMerchantLanguage();
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [width, setWidth] = useState(340);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const measure = () => { if (box.current?.clientWidth) setWidth(box.current.clientWidth); };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  function moved(x: number, y: number): MapPoint {
    const at = project(centre, zoom);
    return unproject({ x: at.x - x, y: at.y - y }, zoom);
  }

  function endDrag(event: React.PointerEvent, commit: boolean) {
    if (drag.current?.id !== event.pointerId) return;
    const x = event.clientX - drag.current.x, y = event.clientY - drag.current.y;
    drag.current = null;
    setOffset({ x: 0, y: 0 });
    if (commit && (x || y)) onMove(moved(x, y));
  }

  const shown = offset.x || offset.y ? moved(offset.x, offset.y) : centre;
  const underPin = tileAt(shown, zoom);
  const steps: Record<string, [number, number]> = {
    ArrowLeft: [24, 0], ArrowRight: [-24, 0], ArrowUp: [0, 24], ArrowDown: [0, -24],
  };

  return (
    <div className="relative overflow-hidden rounded-xl border border-line" dir="ltr">
      <div ref={box} role="group" tabIndex={0} data-testid="pin-map"
        aria-label={text('Map. Drag it, or use the arrow keys, to put the pin on your restaurant.', 'خريطة. اسحبها أو استخدم الأسهم لوضع الدبوس على مطعمك.')}
        className="relative cursor-grab touch-none select-none bg-sand outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sea"
        style={{ height: HEIGHT }}
        onPointerDown={(e) => {
          if (drag.current) return;
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current?.id === e.pointerId) setOffset({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y });
        }}
        onPointerUp={(e) => endDrag(e, true)}
        onPointerCancel={(e) => endDrag(e, false)}
        onKeyDown={(e) => {
          const step = steps[e.key];
          if (!step) return;
          e.preventDefault();
          onMove(moved(...step));
        }}>
        {tilesFor(shown, zoom, width, HEIGHT).map(tile => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={`${attempt}/${tile.key}`} src={tile.src} alt="" width={256} height={256} draggable={false}
            className="pointer-events-none absolute max-w-none" style={{ left: tile.left, top: tile.top }}
            onLoad={() => onDrawn(tile.key, true)}
            onError={() => { onDrawn(tile.key, false); setFailed(old => new Set(old).add(tile.key)); }} />
        ))}
        <svg aria-hidden="true" viewBox="0 0 24 32" width="36" height="48"
          className={`pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full ${placed ? '' : 'opacity-60'}`}>
          <path d="M12 0C5.4 0 0 5.3 0 11.9 0 20.8 12 32 12 32s12-11.2 12-20.1C24 5.3 18.6 0 12 0z" fill="#a43c28" stroke="#fff" strokeWidth="1.5" />
          <circle cx="12" cy="12" r="4.5" fill="#fff" />
        </svg>
      </div>
      <div className="absolute right-2 top-2 flex flex-col gap-2">
        <button type="button" className={control} disabled={zoom >= MAX_ZOOM} aria-label={text('Zoom in', 'تكبير الخريطة')}
          onClick={() => onZoom(zoom + 1)}>+</button>
        <button type="button" className={control} disabled={zoom <= MIN_ZOOM} aria-label={text('Zoom out', 'تصغير الخريطة')}
          onClick={() => onZoom(zoom - 1)}>−</button>
      </div>
      {failed.has(underPin) && !drawn.has(underPin) && (
        <div role="status" className="absolute inset-x-2 top-2 me-14 rounded-lg bg-white p-3 text-sm text-ink" lang={language} dir={direction}>
          <p>{text('The map picture did not load. The other ways still work.', 'لم تظهر صورة الخريطة. الطرق الأخرى ما زالت تعمل.')}</p>
          <button type="button" className="mt-1 min-h-11 font-semibold underline"
            onClick={() => { setFailed(new Set()); setAttempt(n => n + 1); }}>{text('Load the map again', 'إعادة تحميل الخريطة')}</button>
        </div>
      )}
      <a className="absolute bottom-0 right-0 bg-white/80 px-1 text-[11px] text-ink" href="https://www.openstreetmap.org/copyright"
        target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
    </div>
  );
}
