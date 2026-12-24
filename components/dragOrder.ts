'use client';

import { useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

/**
 * Buttons in a row that can be dragged into another order (the user's wish, 2026-12-19: favourite watchlists and the top bar's
 * indicators). Each item is a child of the same element with data-order; a drag starts after 5 px, and the click that ends it
 * is swallowed, so the button isn't pressed.
 */
export function useDragOrder<K extends string>(keys: readonly K[], onOrder: (keys: K[]) => void, axis: 'x' | 'y' = 'x') {
  const dragged = useRef(false);
  /** The key being dragged and the place in front of which it would go (keys.length = at the end) */
  const [drag, setDrag] = useState<{ key: K; to: number } | null>(null);
  const start = (key: K) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const row = e.currentTarget.parentElement!;
    const at = (ev: { clientX: number; clientY: number }) => (axis === 'x' ? ev.clientX : ev.clientY);
    const startAt = at(e);
    let to = -1;
    dragged.current = false;
    const move = (ev: PointerEvent) => {
      if (!dragged.current && Math.abs(at(ev) - startAt) < 5) return;
      dragged.current = true;
      const items = [...row.children].filter((c) => (c as HTMLElement).dataset.order !== undefined);
      to = items.filter((c) => { const r = c.getBoundingClientRect(); return (axis === 'x' ? r.left + r.right : r.top + r.bottom) / 2 < at(ev); }).length;
      setDrag({ key, to });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDrag(null);
      if (!dragged.current) return;
      setTimeout(() => { dragged.current = false; }, 0);
      const from = keys.indexOf(key);
      if (from < 0 || to < 0) return;
      const next = keys.filter((k) => k !== key);
      next.splice(to > from ? to - 1 : to, 0, key);
      if (next.join('\n') !== keys.join('\n')) onOrder(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  /** For the row's onClickCapture */
  const swallow = (e: MouseEvent) => {
    if (!dragged.current) return;
    e.preventDefault();
    e.stopPropagation();
  };
  /** Classes of the item at place i: the one being dragged, and where it would go */
  const classOf = (key: K, i: number) => !drag ? '' : [
    drag.key === key ? 'dragged' : '',
    drag.to === i ? (axis === 'x' ? 'drop-before' : 'drop-above') : '',
    drag.to === keys.length && i === keys.length - 1 ? (axis === 'x' ? 'drop-after' : 'drop-below') : '',
  ].filter(Boolean).join(' ');
  return { start, swallow, classOf };
}
