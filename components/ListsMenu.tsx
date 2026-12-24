'use client';

import { useState } from 'react';
import { shownTicker } from '@/shared/names';
import type { ListItem, Watchlist } from '@/shared/types';
import { partsOf, type Part } from '@/shared/watchlist';
import { AddToListIcon } from './icons';
import Menu from './Menu';

/** A list with more sections shows these first, then Show more */
const FIRST_SECTIONS = 15;

interface Props {
  symbol: string;
  lists: Watchlist[];
  /** What is in each list, as far as it is loaded */
  contents: Record<string, ListItem[]>;
  /** The list that is open in the right panel */
  current: string | null;
  onOpen: () => void;
  /** part = null: the whole list */
  onSet: (id: string, part: Part | null, on: boolean) => void;
  /** Shows the list or the section in the watchlist, at the ticker if it is there */
  onShow: (id: string, part: Part | null) => void;
}

/** The watchlists and their sections, ticked where the ticker is. Stays open, as it can go to several. */
export default function ListsMenu({ symbol, lists, contents, onOpen, onSet, onShow }: Props) {
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  /** Ticked when the menu opened: they show beyond the first 15 too, also while unticked, so that they can be ticked again */
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const toggled = (open: boolean) => {
    if (!open) return;
    onOpen();
    setWhole(new Set());
    setTicked(new Set(lists.flatMap((l) => partsOf(contents[l.id] ?? [], symbol).filter((p) => p.has).map((p) => `${l.id}:${p.at}`))));
    // All folded (the user's wish, 2026-12-19): a list unfolds when the ticker is added to it
    setUnfolded(new Set());
  };
  const fold = (id: string) => setUnfolded((old) => new Set(old.has(id) ? [...old].filter((x) => x !== id) : [...old, id]));
  return (
    <Menu name={<AddToListIcon />} label="Add to watchlist" title="Add to watchlist" className="lists-menu" stay onToggle={toggled}>
      <h2>{shownTicker(symbol)} on watchlists</h2>
      {lists.map((list) => {
        const items = contents[list.id];
        const parts = partsOf(items ?? [], symbol);
        const sections = parts.length > 1;
        const open = sections && unfolded.has(list.id);
        // at 0 is above the first section, so it doesn't count
        const shown = whole.has(list.id) ? parts : parts.filter((p) => p.at <= FIRST_SECTIONS || p.has || ticked.has(`${list.id}:${p.at}`));
        const more = parts.length - shown.length;
        return (
          <section key={list.id} aria-label={list.name}>
            <div className="list-row">
              {sections
                ? <button className="plain fold" aria-expanded={open} aria-label={`Sections of ${list.name}`} onClick={() => fold(list.id)}>{open ? '▾' : '▸'}</button>
                : <span className="fold" />}
              <label>
                <input type="checkbox" aria-label={`On ${list.name}`} disabled={!items} checked={parts.some((p) => p.has)} onChange={(e) => {
                  if (e.target.checked) setUnfolded((old) => new Set([...old, list.id]));
                  onSet(list.id, null, e.target.checked);
                }} />
              </label>
              <button className="plain list-name" onClick={() => onShow(list.id, null)}>{list.name}</button>
            </div>
            {open && shown.map((part) => (
              <div key={part.at} className="part">
                <label>
                  <input type="checkbox" aria-label={`In ${part.name ?? 'the list above its sections'}`} checked={part.has} onChange={(e) => onSet(list.id, part, e.target.checked)} />
                </label>
                <button className={`plain list-name ${part.name === null ? 'muted' : ''}`}
                  onClick={() => onShow(list.id, part)}>{part.name === null ? 'Above the first section' : part.name || '(no name)'}</button>
              </div>
            ))}
            {open && more > 0 && (
              <button className="plain more-sections" aria-label={`Show ${more} more sections of ${list.name}`} onClick={() => setWhole((old) => new Set([...old, list.id]))}>Show more ({more})</button>
            )}
          </section>
        );
      })}
    </Menu>
  );
}
