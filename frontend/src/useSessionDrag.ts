// Dragging a planned session between days in the Predicted Week, and a completed
// workout into the coach chat (`targetAt` / `landingSlot`). Pointer events and
// the Web Animations API rather than HTML5 drag and drop, whose browser-drawn
// ghost cannot tilt, fly or land. The carried card is written straight to its
// element: a pointer move causes no React render, only entering a new target does.

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";

// A card's index once dropped: the last card of its new day.
export const DROPPED = -1;
// Below this a press is a click, which opens the session modal.
const DRAG_THRESHOLD_PX = 5;
// Touch (the phone layout): a finger held this long without moving lifts the
// card; moving further than TOUCH_SLOP_PX first is a scroll, and the press is
// let go. Once lifted, the page no longer scrolls under the finger.
const LONG_PRESS_MS = 380;
const TOUCH_SLOP_PX = 10;
const LIFT_SCALE = 1.04;
const MAX_TILT_DEG = 5;
// Share of the distance to the target tilt covered per pointer move / frame.
const TILT_EASE = 0.25;
const FLY_MS = 280;
// Slightly past the target and back: the card lands rather than stops.
const FLY_EASING = "cubic-bezier(.2, 1.25, .35, 1)";
// Auto-scroll: within this band of the viewport's top or bottom edge, the page
// scrolls toward the edge, faster the closer the cursor gets.
const EDGE_PX = 70;
const EDGE_MAX_SPEED = 18;

export interface SessionRef {
  date: string;
  index: number;
}

export interface DragState extends SessionRef {
  // The target under the cursor (a day, or another target's key), whether or
  // not it takes the drop.
  overDate: string | null;
  width: number;
}

interface Press extends SessionRef {
  startX: number;
  startY: number;
  // Cursor position inside the card, so the card does not jump to the cursor.
  offsetX: number;
  offsetY: number;
  rect: DOMRect;
  pointerId: number;
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function floatTransform(x: number, y: number, tilt: number, scale = LIFT_SCALE): string {
  return `translate(${x}px, ${y}px) rotate(${tilt}deg) scale(${scale})`;
}

function dateUnder(x: number, y: number): string | null {
  // The floating card has pointer-events: none, so this finds what is below it.
  const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-plan-date]");
  return tile?.dataset.planDate ?? null;
}

// Where a card dropped on a day lands: the last card of that day, which is the
// slot the optimistic plan has just given it.
function daySlot(date: string): { rect: DOMRect | null; index: number } {
  const slots = document.querySelectorAll<HTMLElement>(`[data-plan-date="${date}"] [data-plan-card]`);
  return { rect: slots[slots.length - 1]?.getBoundingClientRect() ?? null, index: slots.length - 1 };
}

export function useSessionDrag({
  canDrop,
  onDrop,
  enabled,
  targetAt = dateUnder,
  landingSlot = daySlot,
  autoScroll = false,
  touch = false,
}: {
  // Whether a target takes this drag's card. The source day never does.
  canDrop: (target: string, from: SessionRef) => boolean;
  // Saves the drop. Reject to send the card back to where it came from.
  onDrop: (from: SessionRef, target: string) => Promise<void>;
  enabled: boolean;
  // The drop target under a point. Default: a Predicted Week day.
  targetAt?: (x: number, y: number) => string | null;
  // Where the carried copy lands, measured after the drop is committed.
  landingSlot?: (target: string) => { rect: DOMRect | null; index: number };
  // Scroll the page while the cursor is near the viewport's top or bottom edge.
  autoScroll?: boolean;
  // Lift on a long press of a finger (off: touch only ever scrolls).
  touch?: boolean;
}) {
  const [drag, setDrag] = useState<DragState | null>(null);
  // The card in flight after the release: hidden in its tile until it lands.
  const [landing, setLanding] = useState<SessionRef | null>(null);
  // The card that just landed, for the settle pulse.
  const [settled, setSettled] = useState<SessionRef | null>(null);
  const floatRef = useRef<HTMLDivElement | null>(null);
  const pressRef = useRef<Press | null>(null);
  const draggingRef = useRef(false);
  const busyRef = useRef(false);
  // A release straight after a drag still fires a click on the card.
  const suppressClick = useRef(false);
  const posRef = useRef({ x: 0, y: 0, tilt: 0, scale: LIFT_SCALE, lastX: 0 });
  const tiltFrame = useRef(0);
  const scrollFrame = useRef(0);
  const cleanupRef = useRef<(() => void) | null>(null);
  // Latest props for the window listeners, which live across renders.
  const latest = useRef({ canDrop, onDrop, targetAt, landingSlot });
  latest.current = { canDrop, onDrop, targetAt, landingSlot };

  useEffect(
    () => () => {
      cleanupRef.current?.();
      document.body.classList.remove("session-dragging");
    },
    [],
  );

  // A lifted card keeps the page from scrolling under the finger. The listener
  // is there for as long as touch drags are on, not only during a drag: the
  // browser decides whether a touch may scroll when it starts, from the
  // non-passive listeners already in place.
  useEffect(() => {
    if (!touch) return;
    const onTouchMove = (ev: TouchEvent) => {
      if (draggingRef.current && ev.cancelable) ev.preventDefault();
    };
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => document.removeEventListener("touchmove", onTouchMove);
  }, [touch]);

  const stopListening = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    cancelAnimationFrame(tiltFrame.current);
    cancelAnimationFrame(scrollFrame.current);
    document.body.classList.remove("session-dragging");
  }, []);

  // Fly the floating card from where it is to `rect`, then drop it.
  const flyTo = useCallback((rect: DOMRect | null) => {
    const el = floatRef.current;
    const { x, y, tilt, scale } = posRef.current;
    if (!el || !rect || reducedMotion()) return Promise.resolve();
    const anim = el.animate(
      [
        { transform: floatTransform(x, y, tilt, scale) },
        { transform: floatTransform(rect.left, rect.top, 0, 1) },
      ],
      { duration: FLY_MS, easing: FLY_EASING, fill: "forwards" },
    );
    // A hidden tab stalls the animation and `finished` waits with it, which
    // would leave the copy on screen and block the next drag.
    return Promise.race([
      anim.finished.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => window.setTimeout(resolve, FLY_MS + 120)),
    ]);
  }, []);

  const finish = useCallback(
    async (press: Press, toDate: string | null) => {
      stopListening();
      draggingRef.current = false;
      const from: SessionRef = { date: press.date, index: press.index };
      busyRef.current = true;
      // Anything but a real target: back to where it came from.
      if (!toDate || !latest.current.canDrop(toDate, from)) {
        setLanding(from);
        setDrag((d) => (d ? { ...d, overDate: null } : d));
        await flyTo(press.rect);
        setDrag(null);
        setLanding(null);
        busyRef.current = false;
        return;
      }
      // Commit the optimistic plan now, so the card's new slot can be measured.
      // True/false: a failed save has already put the plan back and said why.
      let saved!: Promise<boolean>;
      flushSync(() => {
        setDrag((d) => (d ? { ...d, overDate: null, date: toDate, index: DROPPED } : d));
        setLanding({ date: toDate, index: DROPPED });
        saved = latest.current.onDrop(from, toDate).then(
          () => true,
          () => false,
        );
      });
      const slot = latest.current.landingSlot(toDate);
      const slotRect = slot.rect;
      await flyTo(slotRect);
      // The copy waits on the slot until the answer is in: the failure path
      // leaves from there.
      if (await saved) {
        setSettled({ date: toDate, index: slot.index });
        window.setTimeout(() => setSettled(null), 450);
      } else {
        if (slotRect) posRef.current = { ...posRef.current, x: slotRect.left, y: slotRect.top, tilt: 0, scale: 1 };
        setLanding(from);
        await flyTo(press.rect);
      }
      setDrag(null);
      setLanding(null);
      busyRef.current = false;
    },
    [flyTo, stopListening],
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>, session: SessionRef) => {
      if (!enabled || busyRef.current || pressRef.current) return;
      const isTouch = e.pointerType === "touch";
      if (e.button !== 0 || (isTouch && !touch)) return; // touch keeps scrolling
      suppressClick.current = false;
      const rect = e.currentTarget.getBoundingClientRect();
      const press: Press = {
        ...session,
        startX: e.clientX,
        startY: e.clientY,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        rect,
        pointerId: e.pointerId,
      };
      pressRef.current = press;

      const place = (clientX: number, clientY: number) => {
        const pos = posRef.current;
        const speed = clientX - pos.lastX;
        pos.lastX = clientX;
        pos.x = clientX - press.offsetX;
        pos.y = clientY - press.offsetY;
        if (!reducedMotion()) {
          const target = Math.max(-MAX_TILT_DEG, Math.min(MAX_TILT_DEG, speed * 0.6));
          pos.tilt += (target - pos.tilt) * TILT_EASE;
        }
        if (floatRef.current) floatRef.current.style.transform = floatTransform(pos.x, pos.y, pos.tilt);
      };

      // The page scrolls under a still cursor near an edge, so the target is
      // looked up again on every scrolled frame, not only on a move.
      const cursor = { x: e.clientX, y: e.clientY };
      const edgeScroll = () => {
        const h = window.innerHeight;
        const depth = cursor.y < EDGE_PX ? cursor.y - EDGE_PX : cursor.y > h - EDGE_PX ? cursor.y - (h - EDGE_PX) : 0;
        if (depth !== 0) {
          const before = window.scrollY;
          window.scrollBy(0, Math.round((depth / EDGE_PX) * EDGE_MAX_SPEED));
          if (window.scrollY !== before) {
            const over = latest.current.targetAt(cursor.x, cursor.y);
            setDrag((d) => (d && d.overDate !== over ? { ...d, overDate: over } : d));
          }
        }
        scrollFrame.current = requestAnimationFrame(edgeScroll);
      };

      // Levels the card out when the cursor stops, as no more moves arrive.
      const settleTilt = () => {
        const pos = posRef.current;
        pos.tilt *= 1 - TILT_EASE / 2;
        if (floatRef.current) floatRef.current.style.transform = floatTransform(pos.x, pos.y, pos.tilt);
        tiltFrame.current = requestAnimationFrame(settleTilt);
      };

      const lift = (x: number, y: number) => {
        draggingRef.current = true;
        suppressClick.current = true;
        posRef.current = { x: press.rect.left, y: press.rect.top, tilt: 0, scale: LIFT_SCALE, lastX: x };
        document.body.classList.add("session-dragging");
        setDrag({ date: press.date, index: press.index, overDate: latest.current.targetAt(x, y), width: press.rect.width });
        if (!reducedMotion()) tiltFrame.current = requestAnimationFrame(settleTilt);
        if (autoScroll) scrollFrame.current = requestAnimationFrame(edgeScroll);
      };

      // A finger lifts the card by holding still, not by moving: a move is the
      // page scrolling. A short buzz says the card is up.
      let holdTimer = 0;
      if (isTouch) {
        holdTimer = window.setTimeout(() => {
          holdTimer = 0;
          if (pressRef.current !== press) return;
          navigator.vibrate?.(12);
          lift(cursor.x, cursor.y);
          place(cursor.x, cursor.y);
        }, LONG_PRESS_MS);
      }
      // The long-press menu (Android) and the callout (iOS) would cover the card.
      const onContextMenu = (ev: Event) => ev.preventDefault();

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== press.pointerId) return;
        cursor.x = ev.clientX;
        cursor.y = ev.clientY;
        const targetAtNow = latest.current.targetAt;
        if (!draggingRef.current) {
          const dist = Math.hypot(ev.clientX - press.startX, ev.clientY - press.startY);
          if (isTouch) {
            // Moved before the hold completed: a scroll, so let it go.
            if (dist > TOUCH_SLOP_PX) release(null);
            return;
          }
          if (dist < DRAG_THRESHOLD_PX) return;
          lift(ev.clientX, ev.clientY);
        }
        place(ev.clientX, ev.clientY);
        const over = targetAtNow(ev.clientX, ev.clientY);
        setDrag((d) => (d && d.overDate !== over ? { ...d, overDate: over } : d));
      };

      const release = (toDate: string | null) => {
        if (holdTimer) window.clearTimeout(holdTimer);
        holdTimer = 0;
        pressRef.current = null;
        if (draggingRef.current) void finish(press, toDate);
        else stopListening();
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== press.pointerId) return;
        release(latest.current.targetAt(ev.clientX, ev.clientY));
        // The click, if any, comes right after this event. A release over
        // another element fires none, and the flag must not eat a later click.
        window.setTimeout(() => {
          suppressClick.current = false;
        }, 0);
      };
      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId === press.pointerId) release(null);
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape" && draggingRef.current) {
          ev.stopPropagation();
          release(null);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
      if (isTouch) {
        window.addEventListener("contextmenu", onContextMenu, true);
      }
      cleanupRef.current = () => {
        if (holdTimer) window.clearTimeout(holdTimer);
        window.removeEventListener("contextmenu", onContextMenu, true);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKey, true);
      };
    },
    [enabled, autoScroll, touch, finish, stopListening],
  );

  // Call first in a card's click handler: true means the click was a drag's.
  const consumeDragClick = useCallback(() => {
    const was = suppressClick.current;
    suppressClick.current = false;
    return was;
  }, []);

  // The floating element's first frame: where it was lifted from, then the lift.
  const attachFloat = useCallback((el: HTMLDivElement | null) => {
    floatRef.current = el;
    if (!el) return;
    const { x, y, tilt } = posRef.current;
    el.style.transform = floatTransform(x, y, tilt);
    if (!reducedMotion()) {
      // `scale` composes with the transform the pointer moves are writing.
      el.animate(
        [
          { scale: String(1 / LIFT_SCALE), opacity: 0.85 },
          { scale: "1", opacity: 1 },
        ],
        { duration: 140, easing: "ease-out" },
      );
    }
  }, []);

  return { drag, landing, settled, onPointerDown, consumeDragClick, attachFloat };
}
