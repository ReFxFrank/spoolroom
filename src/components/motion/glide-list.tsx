"use client";

import { useEffect, useLayoutEffect, useRef, type ComponentProps, type Ref } from "react";
import { DURATION, prefersReducedMotion } from "./easing";
import { GLIDE_EVENT, glideFor, type Glide, type Place } from "./glide";

const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** Off the screen by up to this much (px) still counts: an item is a few hundred high at most. */
const AROUND = 260;

function placesIn(list: HTMLElement): Map<Element, Place> {
  const places = new Map<Element, Place>();
  for (const el of list.children) {
    if (!(el instanceof HTMLElement)) continue;
    // From the list's own corner: what grows above it doesn't count as a move.
    const inside = el.offsetParent === list;
    places.set(el, { x: el.offsetLeft - (inside ? 0 : list.offsetLeft), y: el.offsetTop - (inside ? 0 : list.offsetTop) });
  }
  return places;
}

/** How far a glide that is still under way has left to go. */
function lagOf(el: Element | undefined): Place {
  const [x = 0, y = 0] = el ? getComputedStyle(el).translate.split(" ").map(parseFloat) : [];
  return { x: x || 0, y: y || 0 };
}

/** `translate` and `scale` rather than `transform`, which stays free for the item's own use. */
function travel(el: Element, glide: NonNullable<Glide>, lifted: boolean): Animation {
  if (glide.kind === "arrive") {
    const from = { opacity: 0, translate: lifted ? "0px -14px" : "0px 10px" };
    return el.animate([from, { opacity: 1, translate: "0px 0px" }], { duration: lifted ? DURATION.layout : DURATION.small, easing: EASE });
  }
  const frames: Keyframe[] = [{ translate: `${glide.dx}px ${glide.dy}px` }, { translate: "0px 0px" }];
  if (lifted) frames.splice(1, 0, { scale: 1.07, offset: 0.35 });
  return el.animate(frames, { duration: DURATION.layout, easing: EASE });
}

/**
 * A list whose items glide to their new places when it changes: another filter or order, one done,
 * one added. Give every child a stable key: React then keeps the item's element, and that is what
 * glides. A change in the middle of a glide carries on from where things are. Nothing moves the
 * first time it is shown, nor when less motion is asked for.
 *
 * `lift`: only the parts marked `data-glide="move"` travel, those marked `data-glide="fade"` appear
 * at the new place, and the rest stays (spools off a rack; the boards don't fly).
 *
 * Its children can be Server Components.
 */
export function GlideList({ as = "ul", lift = false, ...props }: ComponentProps<"ul"> & { as?: "ul" | "ol" | "tbody"; lift?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const places = useRef<Map<Element, Place> | null>(null);
  const running = useRef(new WeakMap<Element, Animation[]>());

  useLayoutEffect(() => {
    const list = ref.current;
    if (!list || list.offsetParent === null) return;
    const had = places.current;
    const now = placesIn(list);
    places.current = now;
    if (!had || had.size === 0 || prefersReducedMotion()) return;
    const top = list.getBoundingClientRect().top;
    const view = { from: -top - AROUND, to: -top + window.innerHeight };
    let moved = false;
    for (const [el, at] of now) {
      const was = had.get(el);
      const last = running.current.get(el)?.filter((a) => a.playState === "running") ?? [];
      const parts = lift ? [...el.querySelectorAll('[data-glide="move"]')] : [el];
      const glide = glideFor(was, at, last.length > 0 ? lagOf(parts[0]) : { x: 0, y: 0 }, view);
      if (!glide) continue;
      moved ||= glide.kind === "move";
      last.forEach((a) => a.cancel());
      const fades = lift ? [...el.querySelectorAll('[data-glide="fade"]')] : [];
      running.current.set(el, [
        ...parts.map((part) => travel(part, glide, lift)),
        ...fades.map((part) => part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.small, delay: DURATION.layout / 2, easing: "ease-out", fill: "backwards" })),
      ]);
    }
    if (!moved) return;
    list.dispatchEvent(new Event(GLIDE_EVENT, { bubbles: true }));
    if (!lift) return;
    // An item that may skip painting also clips what leaves its box: not while things travel.
    const open = [...now].filter(([, at]) => at.y >= view.from && at.y <= view.to).map(([el]) => el as HTMLElement);
    for (const el of open) el.style.contentVisibility = "visible";
    const close = setTimeout(() => {
      for (const el of open) el.style.contentVisibility = "";
    }, DURATION.layout + 40);
    return () => {
      clearTimeout(close);
      for (const el of open) el.style.contentVisibility = "";
    };
  });

  // Another width puts items elsewhere without a change to the list, and so does a row that gets its
  // real height only when it comes into sight (content-visibility): from now on they start there.
  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    let size = `${list.offsetWidth} ${list.offsetHeight}`;
    const watch = new ResizeObserver(() => {
      const next = `${list.offsetWidth} ${list.offsetHeight}`;
      if (next === size) return;
      size = next;
      places.current = list.offsetWidth > 0 ? placesIn(list) : null;
    });
    watch.observe(list);
    return () => watch.disconnect();
  }, []);

  // One element type for the type checker; all three take the same attributes.
  const Tag = as as "ul";
  return <Tag ref={ref as Ref<HTMLUListElement>} {...props} />;
}
