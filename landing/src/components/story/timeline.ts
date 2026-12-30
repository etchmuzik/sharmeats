// All visual layers use the same fractional playhead. Scrolling stays native.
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

// Follow the OS on every screen until the visitor explicitly chooses a mode.
export function bindStoryMotion(toggle: EventTarget, signal: AbortSignal, apply: (full: boolean) => void) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let choice: boolean | undefined;
  const fullMotion = () => choice ?? !reduced.matches;
  reduced.addEventListener('change', () => apply(fullMotion()), { signal });
  toggle.addEventListener('click', () => {
    choice = !fullMotion();
    apply(choice);
  }, { signal });
  apply(fullMotion());
}

export function mountStory(root: HTMLElement) {
  const direction = root.dir === 'rtl' ? -1 : 1;
  const one = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const many = (selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const stage = one('.stage'), meal = one('.meal'), shadow = one('.shade');
  const art = one('.art'), daylight = one('.daylight'), sand = one('.daylight > div');
  const motionToggle = one('.motion-option'), motionLabel = one('.motion-option span');
  const rider = one('.rider'), coast = one('.coast'), sun = one('.sun-disc');
  const plate = one('.mahshi'), portrait = one('.portrait'), chef = one('.portrait img');
  const badge = one('.badge'), rays = one('.rays'), label = one('.meal-name');
  const words = many('h1 span'), pointer = one('.pointer');
  const meals = many('.float img'), parcel = many('.parcel');
  const scenes = many('[data-beat]'), steps = many('.steps button');
  const last = scenes.length - 1;
  const progress = many('.steps i'), marker = one('.route i');
  const route = root.querySelector<SVGPathElement>('.route path')!;
  const { width: routeWidth, height: routeHeight } = route.ownerSVGElement!.viewBox.baseVal;
  // Cache the curve in relative coordinates so scrolling needs no layout reads.
  const routeLength = route.getTotalLength();
  const routePoints = Array.from({ length: 151 }, (_, i) => {
    const point = route.getPointAtLength(routeLength * i / 150);
    return { left: point.x / routeWidth * 100 + '%', top: point.y / routeHeight * 100 + '%' };
  });
  const count = one('.count'), cue = one('.scroll-cue'), cueText = one('.scroll-cue span');
  const touch = matchMedia('(pointer: coarse)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let width = 0, height = 0, distance = 1, trackWidth = 0, diameter = 0;
  let frame = 0, lastFrame = 0, chapter = -1, selected = 0;
  let target = 0, playhead = 0;
  let gentle = false;

  function activate(index: number) {
    if (chapter === index) return;
    chapter = index;
    root.dataset.step = String(index);
    steps.forEach((step, i) => {
      if (i === index) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    });
    count.textContent = String(chapter + 1).padStart(2, '0');
    cueText.textContent = steps[index].dataset.cue!;
  }

  function captions(t: number) {
    // Each line of copy can be paused, or scrubbed backwards, mid-fade.
    const fades = [
      1 - ease(.10, .46, t),
      ease(.33, .67, t) - ease(1.22, 1.55, t),
      ease(1.33, 1.71, t) - ease(2.32, 2.56, t),
      ease(2.40, 2.75, t) - ease(3.12, 3.39, t),
      ease(3.39, 3.71, t) - ease(4.10, 4.38, t),
      ease(4.38, 4.70, t) - ease(5.13, 5.40, t),
      ease(5.40, 5.72, t),
    ];
    scenes.forEach((scene, i) => {
      // In reduced motion, keep copy visible while the still image changes.
      const alpha = gentle ? ease(i - .61, i - .42, t) - ease(i + .2, i + .39, t) : fades[i];
      if (!alpha && scene.style.visibility === 'hidden') return;
      const inactive = alpha < .2;
      if (inactive !== scene.inert) {
        if (inactive && scene.contains(document.activeElement)) cue.focus({ preventScroll: true });
        scene.inert = inactive;
      }
      scene.style.opacity = String(alpha);
      scene.style.visibility = alpha === 0 ? 'hidden' : 'visible';
      const lift = (i < t ? -1 : 1) * (1 - alpha);
      scene.style.transform = gentle ? 'none' : 'translate3d(0,' + lift * height * .035 + 'px,0)';
    });
  }

  function paint() {
    const w = width, h = height;
    const vertical = w / h <= 1.2, tablet = vertical && w / h >= .7;
    // Keep the arrival and replay cues behind their corresponding reveals.
    const chapterIndex = playhead < 2.73 ? Math.min(2, Math.round(playhead))
      : playhead < last - .27 ? Math.min(last - 1, Math.round(playhead)) : last;
    activate(chapterIndex);
    captions(playhead);
    progress.forEach((line, i) => line.style.setProperty('--amount', String(clamp(playhead * (1 + .6 / last) - i + .4))));
    const fraction = gentle ? .5 : clamp((playhead - 1.57) / .83);
    const point = routePoints[Math.round(fraction * (routePoints.length - 1))];
    marker.style.left = point.left;
    marker.style.top = point.top;
    const firstLight = gentle
      ? ease(.22,.48,playhead) - ease(2.22,2.48,playhead)
      : ease(.10,.65,playhead) - ease(2.22,2.75,playhead);
    const secondLight = gentle
      ? ease(3.22,3.48,playhead) - ease(5.22,5.48,playhead)
      : ease(3.09,3.66,playhead) - ease(5.16,5.68,playhead);
    const light = firstLight + secondLight;
    const beach = ease(1.16,1.86,playhead) - ease(2.76,3.06,playhead) + ease(4.08,4.82,playhead);
    // The second sunrise grows from the plate, then closes on the chef.
    const offset = !gentle && playhead >= 3 ? 1 - secondLight : 0;
    const rise = vertical && !gentle ? (playhead < 3 ? ease(2.32,2.59,playhead) : offset) * h * .17 : 0;
    const drift = vertical ? 0 : offset * w * .21;
    daylight.style.transform = 'translate3d(' + drift + 'px,' + -rise + 'px,0) scale(' + diameter / 320 * (gentle ? 1 : light) + ')';
    daylight.style.opacity = String(gentle ? light : 1);
    sand.style.opacity = String(beach);
    const lightHeader = light >= (gentle ? .5 : .86);
    root.toggleAttribute('data-light', lightHeader);
    root.toggleAttribute('data-gold', lightHeader && beach < .55);
    root.toggleAttribute('data-edge', !gentle && light > .3 && light < 1);

    // In reduced motion, dissolve between still poses.
    const t = gentle ? Math.round(playhead - .06) : playhead;
    art.style.opacity = String(gentle ? 1 - ease(.30,.50,Math.abs(t - (playhead - .06))) : 1);

    const pack = ease(0, 1, t);
    const drop = ease(1, 1.51, t);
    const load = ease(1.42, 1.87, t);
    const handoff = ease(2.25, 2.67, t);
    const unwrap = ease(2.58, 2.97, t);
    const road = ease(1.39, 1.86, t) * (1 - ease(2.20, 2.55, t));
    const travel = ease(1.48, 2.56, t);

    // The landscape pans further than the rider. The rack on the photograph
    // sits 15.23% across the frame, 54.86% down from its top.
    const bikeSize = Math.min(w * .78, h * (vertical ? .39 : .45));
    const bikeX = w * (.36 + .29 * travel) + (w * .5 + bikeSize * .5) * ease(2.25,2.59,t);
    const wheelY = h * (vertical ? .859 : .868);
    const bike = { x:bikeX, y:wheelY - bikeSize * .5, size:bikeSize, tilt:0 };
    const approach = ease(1.55,1.87,t);
    const distant = { ...bike, x:bike.x - .09*w, size:bike.size * .42, y:wheelY - bike.size * .42 };
    rider.style.transform = transform(blend(distant, bike, approach));
    rider.style.opacity = String(ease(1.58,1.83,t));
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
    const offstage = { ...counter, y: counter.y + counter.size * (vertical ? .62 : .42), tilt: 17, size:0 };
    const delivery = { ...counter, x: end.x, y: end.y, tilt: 5 };
    let bag = blend(offstage, counter, ease(.32, .96, t));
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

    // The plate rolls in over the delivered dish. As it moves aside it
    // uncovers a sun of the same size, with the chef behind it. Every pose
    // is a function of scroll distance, so reversing a swipe retraces it.
    const roll = ease(3.05, 3.88, t);
    const reveal = ease(4.11, 4.84, t);
    const lift = ease(5.1, 5.52, t);
    const serve = ease(5.5, 5.95, t);
    const dinner: Pose = {
      x: w * (vertical ? .5 : .719), y: h * (vertical ? .323 : .514),
      size: vertical ? Math.min(.83*w, .377*h) : Math.min(.441*w, .674*h), tilt: 0,
    };
    const cook: Pose = {
      x: dinner.x, y: dinner.y, size: dinner.size, tilt: 0,
    };
    // In the portrait the chef holds the plate 78% down the frame.
    const hands: Pose = {
      x: cook.x, y: cook.y + .28 * cook.size, size: cook.size * .526, tilt: 0,
    };
    const table: Pose = {
      x: w * (vertical ? .292 : .603), y: h * (vertical ? .399 : .681),
      size: dinner.size * .55, tilt: 0,
    };
    const starter = { ...dinner, x: dinner.x + .79 * dinner.size, y: dinner.y + .2 * dinner.size, size: .54 * dinner.size };
    const dish = blend(blend(blend(blend(starter, dinner, roll), hands, reveal), dinner, lift), table, serve);
    dish.y += Math.sin(reveal * Math.PI) * dinner.size * .045;
    dish.x -= Math.sin(serve * Math.PI) * dinner.size * .044;
    dish.tilt = -62 + 57 * roll + 18 * ease(3.45,4.4,t) - 13 * reveal - 22 * lift + 12 * serve;
    plate.style.transform = transform(dish);
    plate.style.opacity = String(ease(3.13,3.45,t) - ease(4.63,4.84,t) + ease(5.07,5.24,t));
    plate.style.setProperty('--tip', (reveal - lift) * 61 + 'deg');
    const disc = { ...cook, size: cook.size * (1 - .19 * lift) };
    portrait.style.transform = transform(disc);
    portrait.style.opacity = String(ease(4.12,4.36,t) - ease(5.38,5.53,t));
    chef.style.transform = 'translateY(' + (1 - ease(4.14,4.68,t)) * 11 + '%)';

    const exchange = ease(3, 3.64, t);
    const returnMeal = ease(5.52, 5.68, t);
    const closing = { ...end, x: w * (vertical ? .573 : .748), y: h * (vertical ? .31 : .485), size: end.size * .88, tilt: -7 };
    food = blend(food, { ...end, x: end.x - end.size * .09, y: end.y - .25*end.size, size: end.size * .58, tilt: -13 }, exchange);
    food = blend(food, closing, serve);
    meal.style.transform = transform(food);
    meal.style.opacity = String(1 - ease(1.42,1.5,t) + ease(2.58,2.64,t) - ease(3.31,3.5,t) + returnMeal);
    const decoration = 1 - ease(.07,.45,t) + ease(2.76,3,t) - ease(3.07,3.42,t) + ease(5.68,5.98,t);
    badge.style.opacity = String(decoration);
    badge.style.transform = 'rotate(' + (1 - decoration) * 85 + 'deg)';
    rays.style.opacity = String(decoration);
    const base = blend(blend(blend(hero, counter, ease(.18,.53,t)), end, unwrap), closing, serve);
    shadow.style.transform = transform({ ...base, y:base.y + base.size * .544, size:base.size * .92, tilt:0 });
    shadow.style.opacity = String(1 - ease(1.3,1.62,t) + ease(2.76,3,t) - exchange + returnMeal);

    // Part the two words around the moving meal. Only the scenery and the
    // illustration move across the viewport, so all controls stay reachable.
    const part = gentle ? 0 : ease(0, .58, t);
    words.forEach((word,i) => {
      word.style.transform = 'translate3d(' + (i ? 1 : -1) * direction * part * 8 + '%,0,0)';
    });
    pointer.style.opacity = String(1 - ease(.18,.41,t));
  }

  function tick(now: number) {
    // Don't count idle time as a big first frame after a pause. Limit how
    // far a coalesced scroll event can move the artwork in a single frame.
    const dt = lastFrame ? Math.min(32, now - lastFrame) : 16;
    lastFrame = now;
    const change = (target - playhead) * (1 - Math.exp(-dt / (touch.matches ? 72 : 56)));
    const limit = dt * .0035;
    playhead += Math.max(-limit, Math.min(limit, change));
    if (gentle || Math.abs(playhead - target) < .00025) playhead = target;
    paint();
    frame = playhead !== target ? requestAnimationFrame(tick) : 0;
    if (!frame) lastFrame = 0;
  }
  function readPosition() {
    target = clamp(scrollY / distance) * last;
    if (!frame) frame = requestAnimationFrame(tick);
  }
  function measure() {
    width = art.clientWidth;
    height = art.clientHeight;
    const viewport = stage.clientHeight;
    diameter = Math.hypot(width, viewport) + 4;
    distance = Math.max(1, root.offsetHeight - viewport);
    const vertical = width / height <= 1.2;
    trackWidth = Math.max(width * 1.24,height * (vertical ? 1.67 : 1.92));
    coast.style.width = trackWidth + 'px';
    coast.style.height = height * (vertical ? .356 : .41) + 'px';
    coast.style.bottom = height * .088 + 'px';
    readPosition();
    // A toolbar resize must not snap the current frame to the end of a swipe.
    if (!root.hasAttribute('data-ready')) {
      playhead = target;
      paint();
      root.dataset.ready = '';
    }
  }
  function jump(index: number) {
    window.scrollTo({ top: distance * index / last, behavior: gentle ? 'instant' : 'smooth' });
  }
  function choose(delta: number) {
    selected = (selected + delta + meals.length) % meals.length;
    meals.forEach((element, i) => { element.dataset.selected = String(i === selected); });
    label.textContent = meals[selected].dataset.name!;
    if (!gentle) label.animate([
      { opacity:0, transform:'translateY(6px)' }, { opacity:1, transform:'translateY(0)' },
    ], { duration:240, easing:'ease-out' });
  }

  // Observe swipes only over the featured dish. Leave vertical scrolling,
  // pinch zoom and the browser's back gesture to the device.
  let swipe: Touch | undefined;
  root.addEventListener('touchstart', event => {
    swipe = undefined;
    if (event.touches.length !== 1 || scenes[0].inert || root.querySelector('dialog[open]')) return;
    const finger = event.touches[0];
    const box = meal.getBoundingClientRect();
    if (finger.clientX > box.left && finger.clientX < box.right &&
        finger.clientY > box.top && finger.clientY < box.bottom) swipe = finger;
  }, { passive: true, signal });
  root.addEventListener('touchcancel', () => { swipe = undefined; }, { passive: true, signal });
  root.addEventListener('touchend', event => {
    const start = swipe;
    swipe = undefined;
    if (!start || scenes[0].inert || event.changedTouches[0]?.identifier !== start.identifier) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - start.clientX;
    if (Math.abs(dx) > 45 && Math.abs(end.clientY - start.clientY) < 30) choose(dx < 0 ? direction : -direction);
  }, { passive: true, signal });

  // This selection personalizes the story only. The app confirms delivery.
  function selectArea(button: HTMLElement) {
    const area = button.dataset.place!;
    many('[data-place]').forEach(option => option.setAttribute('aria-pressed', String(option === button)));
    one('.area-button span').textContent = area;
    one('.dest').textContent = area;
    many('[data-delivery]').forEach(line => {
      line.textContent = line.dataset.delivery!.replace('{area}', area);
    });
    button.closest('dialog')?.close();
  }

  bindStoryMotion(motionToggle, signal, full => {
    gentle = !full;
    root.toggleAttribute('data-full-motion', full);
    motionToggle.setAttribute('aria-pressed', String(full));
    motionLabel.textContent = full ? motionToggle.dataset.on! : motionToggle.dataset.off!;
    readPosition();
  });
  root.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>('button,a,dialog');
    if (!target) return;
    if (target.dataset.place) {
      selectArea(target);
    } else if (target.dataset.jump !== undefined) {
      event.preventDefault();
      jump(Number(target.dataset.jump));
    } else if (target === cue) {
      jump((chapter + 1) % scenes.length);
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
  measure();
  return () => {
    root.removeAttribute('data-ready');
    root.removeAttribute('data-full-motion');
    listeners.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
