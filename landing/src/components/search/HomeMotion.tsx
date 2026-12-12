'use client';

import { useEffect, useRef } from 'react';

export default function HomeMotion() {
  const anchor = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const home = anchor.current?.closest<HTMLElement>('.sharm-home');
    const scene = home?.querySelector<HTMLElement>('.home-scene');
    const beach = home?.querySelector<HTMLElement>('.home-beach');
    if (!home || !scene || !beach) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let observer: IntersectionObserver | undefined;

    function paint() {
      frame = 0;
      if (!scene || !beach) return;
      const hero = scene.getBoundingClientRect();
      const banner = beach.getBoundingClientRect();
      const height = window.innerHeight;
      if (hero.bottom > 0) {
        const travel = Math.max(0, -hero.top / hero.height);
        scene.style.setProperty('--travel', String(travel));
      }
      if (banner.bottom > 0 && banner.top < height) {
        const progress = (height - banner.top) / (height + banner.height);
        beach.style.setProperty('--pan', String(progress - .5));
      }
    }

    function request() {
      if (!frame) frame = requestAnimationFrame(paint);
    }

    function stop() {
      cancelAnimationFrame(frame);
      frame = 0;
      window.removeEventListener('scroll', request);
      window.removeEventListener('resize', request);
      observer?.disconnect();
      home?.querySelectorAll('[data-waiting]').forEach(node => node.removeAttribute('data-waiting'));
      scene?.style.removeProperty('--travel');
      beach?.style.removeProperty('--pan');
    }

    function start() {
      stop();
      if (reduced.matches || !home) return;
      window.addEventListener('scroll', request, { passive: true });
      window.addEventListener('resize', request);
      request();
      if (!('IntersectionObserver' in window)) return;
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.removeAttribute('data-waiting');
          observer?.unobserve(entry.target);
        }
      });
      const targets = '.home-duo, .home-plate, .home-steps li, .home-partner-layout, .home-ledger > div, .home-map';
      home.querySelectorAll(targets).forEach(node => {
        if (node.getBoundingClientRect().top < window.innerHeight) return;
        node.setAttribute('data-waiting', '');
        observer?.observe(node);
      });
    }

    start();
    reduced.addEventListener('change', start);
    return () => {
      stop();
      reduced.removeEventListener('change', start);
    };
  }, []);

  return <span ref={anchor} hidden/>;
}
