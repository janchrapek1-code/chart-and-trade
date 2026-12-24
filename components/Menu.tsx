'use client';

import { useEffect, useRef, type ReactNode } from 'react';

interface Props {
  /** What the button shows */
  name: ReactNode;
  /** Its accessible name, when name isn't text */
  label?: string;
  title?: string;
  className?: string;
  /** Right = the list opens towards the left, for a button at the right edge */
  right?: boolean;
  /** The open list stays where it is, although what it changes moves its button */
  stay?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}

/** Space between the list and the edges of the window */
const EDGE = 8;

/** Stays open while something in it is used; a click elsewhere or Escape closes it */
export default function Menu({ name, label, title, className, right, stay, onToggle, children }: Props) {
  const box = useRef<HTMLDetailsElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Fixed to the window (globals.css), so it can't make the page scroll. Under its button, moved as far as needed to be all in the window.
  useEffect(() => {
    const [el, button] = [list.current!, box.current!];
    const place = () => {
      if (!button.open) return;
      el.style.translate = '';
      const { left, right: end } = el.getBoundingClientRect();
      const wanted = right ? button.getBoundingClientRect().right - end : 0;
      const x = Math.max(EDGE - left, Math.min(wanted, document.documentElement.clientWidth - EDGE - end));
      el.style.translate = x ? `${x}px` : '';
    };
    let [frame, at, room] = [0, 0, 0];
    const look = () => [button.getBoundingClientRect().right, document.documentElement.clientWidth];
    // Nothing tells of a button that only moves (a star in the list adds one before it), and a resize event can be missing
    const follow = () => {
      const [nowAt, nowRoom] = look();
      if (nowRoom !== room) return underButton();
      if (nowAt !== at) {
        at = nowAt;
        place();
      }
      frame = requestAnimationFrame(follow);
    };
    const underButton = () => {
      cancelAnimationFrame(frame);
      if (stay) {
        el.style.left = el.style.translate = '';
        if (button.open) el.style.left = `${el.getBoundingClientRect().left}px`;
      }
      place();
      if (!button.open) return;
      [at, room] = look();
      frame = requestAnimationFrame(follow);
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);
    button.addEventListener('toggle', underButton);
    window.addEventListener('resize', underButton);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); button.removeEventListener('toggle', underButton); window.removeEventListener('resize', underButton); };
  }, [right, stay]);
  useEffect(() => {
    const close = () => {
      const el = box.current!;
      if (!el.open) return;
      // A hidden field wouldn't report that it was left, and what was typed would be lost
      if (el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      el.open = false;
    };
    const outside = (e: Event) => { if (e.target instanceof Node && !box.current!.contains(e.target)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside);
      window.removeEventListener('keydown', key);
    };
  }, []);
  return (
    <details ref={box} className={`menu ${className ?? ''} ${right ? 'right' : ''}`} onToggle={(e) => onToggle?.(e.currentTarget.open)}>
      <summary aria-label={label} title={title}>{name}</summary>
      {/* A link opens a new tab: the list is done with (the user's wish, 2026-12-21). After the click, so that the link still works. */}
      <div ref={list} onClick={(e) => { if (e.target instanceof Element && e.target.closest('a[href]')) setTimeout(() => { if (box.current) box.current.open = false; }); }}>{children}</div>
    </details>
  );
}
