'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { boldParts, isActionLine, isHintLine, lineMarks, plainText, splitHint, withActions } from '@/shared/hints';

const DELAY = 300;

/** A hint's text: values marked with bold() in bold, a line of HINT_LINE as a separator */
export function HintText({ text }: { text: string }) {
  const lines = withActions(text).split('\n');
  return (
    <>
      {lines.map((line, n) => (isHintLine(line) ? <hr key={n} className="hint-sep" /> : (
        <span key={n} className={[isActionLine(line) ? 'hint-action' : '', lineMarks(line).tone ? `hint-tone hint-tone-${lineMarks(line).tone}` : '', lineMarks(line).sub ? 'hint-sub' : ''].filter(Boolean).join(' ') || undefined}>{boldParts(lineMarks(line).text).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}{n < lines.length - 1 && !isHintLine(lines[n + 1]) ? '\n' : ''}</span>
      )))}
    </>
  );
}

/**
 * The page's box for every hint: an element's `title` is moved to `data-hint` under the mouse (so the browser's own box doesn't
 * show) and shown with a background, like the chart's hints.
 */
export default function Hints() {
  const [tip, setTip] = useState<{ text: string; rect: DOMRect } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    let el: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watch: MutationObserver | undefined;
    // Takes the element's title, also when React sets it again with a new value while the mouse is there
    const take = (e: HTMLElement) => {
      const t = e.getAttribute('title');
      if (t == null) return;
      e.dataset.hint = t;
      e.removeAttribute('title');
      if (!e.hasAttribute('aria-label') && !e.hasAttribute('aria-description')) e.setAttribute('aria-description', plainText(t));
    };
    const hide = () => {
      clearTimeout(timer);
      watch?.disconnect();
      if (el?.dataset.hint != null && !el.hasAttribute('title')) {
        // Gives the title back, so that React's later updates and the next hover find it as it was
        el.setAttribute('title', el.dataset.hint);
        delete el.dataset.hint;
      }
      el = null;
      setTip(null);
    };
    // A disabled control gets no mouse events (CSS gives it pointer-events: none, as browsers differ), so it is found by place
    // among the descendants of what is under the mouse
    const DISABLED = ':disabled[title], :disabled[data-hint]';
    const disabledAt = (at: Element, x: number, y: number) => {
      let found: HTMLElement | null = null;
      for (const e of at.querySelectorAll<HTMLElement>(DISABLED)) {
        const r = e.getBoundingClientRect();
        if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) found = e;
      }
      return found;
    };
    const move = (ev: MouseEvent) => {
      const at = ev.target as Element | null;
      if (!at?.closest) return;
      // data-hint: the element shown, whose title is taken
      const target = disabledAt(at, ev.clientX, ev.clientY) ?? at.closest<HTMLElement>('[title], [data-hint]');
      if (target === el) return;
      hide();
      if (!target) return;
      const text = target.getAttribute('title') ?? '';
      if (!text.trim()) return;
      el = target;
      take(target);
      watch = new MutationObserver(() => {
        if (!el || el.getAttribute('title') == null) return;
        take(el);
        setTip((now) => (now ? { ...now, text: el!.dataset.hint ?? now.text } : now));
      });
      watch.observe(target, { attributes: true, attributeFilter: ['title'] });
      timer = setTimeout(() => { if (el === target && target.isConnected) setTip({ text: target.dataset.hint ?? text, rect: target.getBoundingClientRect() }); }, DELAY);
    };
    const out = (ev: MouseEvent) => { if (el && !ev.relatedTarget) hide(); };
    // Clicks on a disabled control would reach what is behind it: they end there, as without pointer-events: none
    const swallow = (ev: MouseEvent) => {
      const at = ev.target as Element | null;
      if (!at?.querySelectorAll || !disabledAt(at, ev.clientX, ev.clientY)) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
    };
    const pressed = (ev: MouseEvent) => { hide(); swallow(ev); };
    const SWALLOWED = ['pointerdown', 'pointerup', 'mouseup', 'click', 'dblclick', 'contextmenu'] as const;
    document.addEventListener('mousemove', move, true);
    document.addEventListener('mouseout', out, true);
    document.addEventListener('mousedown', pressed, true);
    for (const t of SWALLOWED) document.addEventListener(t, swallow, true);
    document.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      hide();
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseout', out, true);
      document.removeEventListener('mousedown', pressed, true);
      for (const t of SWALLOWED) document.removeEventListener(t, swallow, true);
      document.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  // Below the element, above it where there is no room, always on screen
  useLayoutEffect(() => {
    if (!tip || !box.current) { setPos(null); return; }
    const { width, height } = box.current.getBoundingClientRect();
    const r = tip.rect;
    const below = r.bottom + 6;
    const top = below + height <= innerHeight - 8 ? below : Math.max(8, r.top - 6 - height);
    const left = Math.max(8, Math.min(r.left, innerWidth - width - 8));
    setPos({ left, top });
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div ref={box} className="close-tip hint-box" role="tooltip"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}>
      {(() => { const { title, description } = splitHint(tip.text); return <>{title && <div className="hint-title">{plainText(title)}</div>}<div className={title ? 'hint-text' : undefined}><HintText text={description} /></div></>; })()}
    </div>,
    document.body,
  );
}
