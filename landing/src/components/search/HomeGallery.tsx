'use client';

import { useRef, useState } from 'react';
import Image from 'next/image';
import type { Locale } from '@/i18n/dictionaries';

const photos = ['shawarma', 'burger', 'pizza'];
const labels = {
  en: ['Chicken shawarma', 'Double cheeseburger', 'Margherita pizza', 'Previous photo', 'Next photo'],
  ar: ['شاورما فراخ', 'دبل تشيز برجر', 'بيتزا مارجريتا', 'الصورة السابقة', 'الصورة التالية'],
  it: ['Shawarma di pollo', 'Doppio cheeseburger', 'Pizza margherita', 'Foto precedente', 'Foto successiva'],
  de: ['Hähnchen-Schawarma', 'Doppel-Cheeseburger', 'Pizza Margherita', 'Vorheriges Foto', 'Nächstes Foto'],
  ru: ['Шаурма с курицей', 'Двойной чизбургер', 'Пицца Маргарита', 'Предыдущее фото', 'Следующее фото'],
};

export default function HomeGallery({ lang }: { lang: Locale }) {
  const [active, setActive] = useState(0);
  const start = useRef<number | null>(null);
  const text = labels[lang];
  const forward = lang === 'ar' ? -1 : 1;
  function move(step: number) {
    setActive(index => (index + step + photos.length) % photos.length);
  }

  return <div className="home-gallery">
    <div className="home-postcard">
      <div className="home-photos"
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          start.current = event.clientX;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerCancel={() => { start.current = null; }}
        onPointerUp={event => {
          if (!event.isPrimary || start.current === null) return;
          const distance = start.current - event.clientX;
          start.current = null;
          if (Math.abs(distance) > 40) move(Math.sign(distance) * forward);
        }}>
        {photos.map((photo, index) => (
          <Image unoptimized key={photo} src={'/home-media/coast-' + photo + '.webp'} alt=""
            draggable={false} width="1122" height="1402"
            loading={index === 0 ? 'eager' : 'lazy'} fetchPriority={index === 0 ? 'high' : 'low'}
            className={index === active ? 'is-front' : undefined}/>
        ))}
      </div>
      <div className="home-photo-bar">
        <span aria-live="polite" aria-atomic="true">{text[active]}</span>
        <div className="home-photo-controls">
          {[-1, 1].map(step => <button type="button" key={step}
            aria-label={step === 1 ? text[4] : text[3]} onClick={() => move(step)}>
            <svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true">
              <path transform={step * forward === 1 ? undefined : 'rotate(180 12 12)'}
                d="M3 12h17m-7-7 7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>)}
        </div>
      </div>
    </div>
    <svg className="home-sun" aria-hidden="true" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round">
      <path d="M88 59c2 21-17 32-34 29S25 70 32 51c6-17 23-23 36-19s19 14 20 27Z"/>
      <path d="m55 5 2 15m25-11-6 14m30 4-13 9m21 19-14 1m10 25-14-6m-5 29-9-12m-19 23-1-14m-27 8 6-14m-28-3 13-10M5 65l15-2M9 38l14 5m8-29 8 12"/>
    </svg>
    <svg className="home-waves" aria-hidden="true" viewBox="0 0 130 56" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round">
      <path d="M4 20Q17 1 32 15T62 15T92 15T125 10M8 45Q21 26 36 40T66 40T96 40T125 36"/>
    </svg>
  </div>;
}
