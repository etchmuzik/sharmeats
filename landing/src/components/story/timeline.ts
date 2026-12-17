// Positions are measured in viewport pixels. The native scroll range is three
// trips between four stops. No wheel/touch interception or autoplay.
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t;
function ease(from: number, to: number, position: number) {
  const t = clamp((position - from) / (to - from));
  return t * t * (3 - 2 * t);
}

type Pose = { x: number; y: number; size: number; tilt: number };
function blend(a: Pose, b: Pose, t: number): Pose {
  return {
    x: mix(a.x, b.x, t), y: mix(a.y, b.y, t),
    size: mix(a.size, b.size, t), tilt: mix(a.tilt, b.tilt, t),
  };
}

// One transform per layer. The source dimensions are fixed, even as objects
// change hands. In particular, both faces of the bag share a single pose.
function transform({ x, y, size, tilt }: Pose, base = 500) {
  return 'translate3d(' + x + 'px,' + y + 'px,0) rotate(' + tilt + 'deg) scale('
    + size / base + ') translate(-50%,-50%)';
}

export function mountStory(root: HTMLElement) {
  const one = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const many = (selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const stage = one('.stage'), meal = one('.meal'), shadow = one('.shade');
  const rider = one('.rider'), coast = one('.coast'), sun = one('.sun-disc');
  const badge = one('.badge'), rays = one('.rays'), label = one('.meal-name');
  const words = many('h1 span'), pointer = one('.pointer');
  const meals = many('.float img'), parcel = many('.parcel');
  const scenes = many('[data-beat]'), steps = many('.steps button');
  const count = one('.count'), cue = one('.scroll-cue'), cueText = one('.scroll-cue span');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let width = 0, height = 0, distance = 1, trackWidth = 0;
  let frame = 0, lastFrame = 0, chapter = -1, selected = 0;
  let target = 0, playhead = 0;

  function activate(index: number) {
    if (chapter === index) return;
    chapter = index;
    root.dataset.step = String(index);
    scenes.forEach((scene, i) => {
      if (index !== i && scene.contains(document.activeElement)) cue.focus({ preventScroll: true });
      scene.inert = index !== i;
      if (i === index) steps[i].setAttribute('aria-current', 'step');
      else steps[i].removeAttribute('aria-current');
    });
    count.textContent = '0' + (chapter + 1);
    cueText.textContent = ['Scroll to explore', 'Follow the order', 'See it arrive', 'Back to start'][index];
  }

  function paint() {
    const w = width, h = height;
    const vertical = w / h <= 1.2, tablet = vertical && w / h >= .7;
    const chapterIndex = Math.round(playhead);
    const t = reduced.matches ? chapterIndex : playhead;
    activate(chapterIndex);

    const pack = ease(.025, .94, t);
    const drop = ease(1.05, 1.51, t);
    const load = ease(1.42, 1.87, t);
    const handoff = ease(2.25, 2.67, t);
    const unwrap = ease(2.58, 2.97, t);
    const road = ease(1.49, 1.8, t) * (1 - ease(2.27, 2.49, t));
    const travel = ease(1.55, 2.51, t);

    // The landscape pans further than the rider. The rack on the photograph
    // sits 15.23% across the frame, 54.86% down from its top.
    const bikeSize = Math.min(w * .78, h * (vertical ? .39 : .45));
    const bikeX = w * (.36 + .29 * travel) + (w * .5 + bikeSize * .5) * ease(2.25,2.59,t);
    const wheelY = h * (vertical ? .859 : .868);
    const bike = { x:bikeX, y:wheelY - bikeSize * .5, size:bikeSize, tilt:0 };
    const approach = ease(1.62,1.83,t);
    const distant = { ...bike, x:bike.x - .09*w, size:bike.size * .42, y:wheelY - bike.size * .42 };
    rider.style.transform = transform(blend(distant, bike, approach));
    rider.style.opacity = String(ease(1.69,1.81,t));
    const pan = vertical ? .12 + .39 * travel : .16 + .68 * travel;
    coast.style.transform = 'translate3d(' + ((w - trackWidth) * pan) + 'px,0,0)';
    coast.style.opacity = String(road);
    sun.style.transform = transform({
      x: w * (.8 - .09 * travel), y: h * (.555 - .054 * travel),
      size: Math.min(w * .22,h * .142), tilt:0,
    },200);
    sun.style.opacity = String(road);

    const counter: Pose = {
      x: w * (vertical ? .5 : .702), y: h * (vertical ? .405 : .65),
      size: vertical ? Math.min(w * .59,h * .25) : Math.min(w * .363,h * .448), tilt: -4,
    };
    const rack: Pose = {
      x: bike.x - bikeSize * .3477, y: bike.y - bikeSize * .083,
      size: bikeSize * .302, tilt: 0,
    };
    const end: Pose = {
      x: w * (vertical ? .5 : .703), y: h * (vertical ? .337 : .542),
      size: vertical ? Math.min(w * .76,h * .37) : Math.min(w * .407,h * .572), tilt: 9,
    };
    const offstage = { ...counter, y: counter.y + counter.size * .42, tilt: 17, size:0 };
    const delivery = { ...counter, x: end.x, y: end.y, tilt: 5 };
    let bag = blend(offstage, counter, ease(.33, .89, t));
    bag = blend(bag, rack, load);
    if (t > 1.42) bag.x = mix(counter.x, rack.x, ease(1.42,1.79,t));
    bag.y -= Math.sin(load * Math.PI) * h * (vertical ? 0 : .052);
    bag = blend(bag, delivery, handoff);
    bag.y -= Math.sin(handoff * Math.PI) * h * (vertical ? 0 : .084);
    if (vertical) {
      // Move through the space between the two mobile captions.
      const pass = ease(1.38,1.5,t) - ease(1.5,1.75,t);
      bag.size *= 1 - pass * .32;
      bag.y += pass * .043 * h;
      if (t > 2.25) {
        const exit = ease(2.34,2.5,t) - ease(2.5,2.65,t);
        bag.size *= 1 - exit * .24;
        bag.y = mix(rack.y, delivery.y, ease(2.33,2.64,t));
      }
    }
    bag = blend(bag, offstage, ease(2.69,2.94,t));
    const bagTransform = transform(bag);
    parcel.forEach(layer => { layer.style.transform = bagTransform; });

    const hero: Pose = {
      x: w * .5, y: h * (vertical ? (tablet ? .48 : .5) : .58),
      size: vertical ? Math.min(w * .64, h * .303) : Math.min(w * .37,h * .54), tilt: -10,
    };
    const cooking: Pose = {
      x: counter.x - counter.size * .04, y: h * (vertical ? .214 : .32),
      size: counter.size * .765, tilt: 9,
    };
    const inside = { ...bag, y: bag.y + bag.size * .082, size: bag.size * .465 };
    let food = blend(hero, cooking, pack);
    food = blend(food, inside, drop);
    food = blend(food, end, unwrap);
    food.y -= Math.sin(unwrap * Math.PI) * h * (vertical ? .09 : .14);
    meal.style.transform = transform(food);
    meal.style.opacity = String(1 - ease(1.42,1.5,t) + ease(2.58,2.64,t));
    const decoration = 1 - ease(.07,.45,t) + ease(2.76,3,t);
    badge.style.opacity = String(decoration);
    badge.style.transform = 'rotate(' + (1 - decoration) * 85 + 'deg)';
    rays.style.opacity = String(decoration);
    const base = blend(blend(hero, counter, ease(.18,.53,t)), end, unwrap);
    shadow.style.transform = transform({ ...base, y:base.y + base.size * .544, size:base.size * .92, tilt:0 });
    shadow.style.opacity = String(1 - ease(1.3,1.62,t) + ease(2.76,3,t));

    // Part the two words around the moving meal. Only the scenery and the
    // illustration move across the viewport, so all controls stay reachable.
    const part = ease(.06, .57, t);
    words.forEach((word,i) => {
      word.style.transform = 'translate3d(' + (i ? 1 : -1) * part * 8 + '%,0,0)';
    });
    pointer.style.opacity = String(1 - ease(.18,.41,t));
  }

  function tick(now: number) {
    const dt = Math.min(64, now - lastFrame);
    lastFrame = now;
    playhead = mix(playhead, target, 1 - Math.exp(-dt / 63));
    if (reduced.matches || Math.abs(playhead - target) < .0005) playhead = target;
    paint();
    frame = playhead !== target ? requestAnimationFrame(tick) : 0;
  }
  function readPosition() {
    target = clamp(scrollY / distance) * 3;
    if (!frame) frame = requestAnimationFrame(tick);
  }
  function measure() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    distance = Math.max(1, root.offsetHeight - height);
    const vertical = width / height <= 1.2;
    trackWidth = Math.max(width * 1.24,height * (vertical ? 1.67 : 1.92));
    coast.style.width = trackWidth + 'px';
    coast.style.height = height * (vertical ? .356 : .41) + 'px';
    coast.style.bottom = height * .088 + 'px';
    readPosition();
    playhead = target;
    paint();
    root.dataset.ready = '';
  }
  function jump(index: number) {
    window.scrollTo({ top: distance * index / 3, behavior: reduced.matches ? 'instant' : 'smooth' });
  }
  function choose(delta: number) {
    selected = (selected + delta + meals.length) % meals.length;
    meals.forEach((element, i) => { element.dataset.selected = String(i === selected); });
    label.textContent = meals[selected].dataset.name!;
    if (!reduced.matches) label.animate([
      { opacity:0, transform:'translateY(6px)' }, { opacity:1, transform:'translateY(0)' },
    ], { duration:240, easing:'ease-out' });
  }

  root.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>('button,a,dialog');
    if (!target) return;
    if (target.dataset.jump !== undefined) {
      event.preventDefault();
      jump(Number(target.dataset.jump));
    } else if (target === cue) {
      jump((chapter + 1) % 4);
    } else if (target.dataset.change) {
      choose(Number(target.dataset.change));
    } else if (target.dataset.panel) {
      root.querySelector<HTMLDialogElement>('dialog[open]')?.close();
      root.querySelector<HTMLDialogElement>('#' + target.dataset.panel)?.showModal();
    } else if (target.hasAttribute('data-close') || event.target instanceof HTMLDialogElement) {
      target.closest('dialog')?.close();
    }
  }, { signal });
  const observer = new ResizeObserver(measure);
  observer.observe(stage);
  observer.observe(root);
  document.addEventListener('scroll', readPosition, { passive:true, signal });
  reduced.addEventListener('change', measure, { signal });
  measure();
  return () => {
    listeners.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
