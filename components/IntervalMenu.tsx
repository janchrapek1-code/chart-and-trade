'use client';

import { INTERVALS, type Interval } from '@/shared/types';
import Menu from './Menu';

interface Props {
  interval: Interval;
  /** The intervals that aren't in the top bar */
  unstarred: Interval[];
  /** The folded sections */
  folded: string[];
  onChoose: (interval: Interval) => void;
  onStar: (interval: Interval) => void;
  onFold: (section: string) => void;
}

const ALL = Object.keys(INTERVALS) as Interval[];
const SECTIONS = [...new Set(ALL.map((i) => INTERVALS[i].section))];

function Chevron() {
  return <svg width="11" height="7" viewBox="0 0 11 7" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M1 1l4.5 4.5L10 1" /></svg>;
}

/** All intervals in folding sections. A star keeps one in the top bar, and leaves the menu open. */
export default function IntervalMenu({ interval, unstarred, folded, onChoose, onStar, onFold }: Props) {
  return (
    <Menu name={<><span className="current-interval">{INTERVALS[interval].label}</span><Chevron /></>} label={`All intervals, now ${INTERVALS[interval].name}`}
      title="All intervals" className="interval-menu" stay>
      {SECTIONS.map((section) => (
        <section key={section}>
          <button className="fold" aria-expanded={!folded.includes(section)} onClick={() => onFold(section)}>{section}<Chevron /></button>
          {!folded.includes(section) && ALL.filter((i) => INTERVALS[i].section === section).map((i) => {
            const { name } = INTERVALS[i];
            const starred = !unstarred.includes(i);
            return (
              <div key={i} className={`row ${i === interval ? 'current' : ''}`}>
                <button className="choose" aria-current={i === interval || undefined}
                  onClick={(e) => { onChoose(i); e.currentTarget.blur(); e.currentTarget.closest('details')!.open = false; }}>{name}</button>
                <button className="favourite" aria-pressed={starred} aria-label={`${name} in the top bar`}
                  title={starred ? 'Remove from the top bar' : 'Show in the top bar'} onClick={() => onStar(i)}>{starred ? '★' : '☆'}</button>
              </div>
            );
          })}
        </section>
      ))}
    </Menu>
  );
}
