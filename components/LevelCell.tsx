import type { LevelChance } from '@/shared/types';
import { chanceHint, framedOf, frameView, nearFrame, percentChance, type Frames, type Near } from './nearLevels';

interface Props {
  price: string;
  asset: string;
  /** The levels with frames that are this cell's: of a group's row all of that kind */
  near: Near[];
  frames: Frames;
  chance?: LevelChance;
  week: boolean;
  /** The level is one of several positions', as the row is their group's */
  of?: number;
  num?: boolean;
}

/** A level's price with the chance of reaching it below, framed while it is close unless the frame is hidden */
export default function LevelCell({ price, asset, near, frames, chance, week, of, num }: Props) {
  const { shown, level, hint: ofAll, toggle } = frameView(near, asset, week, frames);
  const close = framedOf(level);
  // One that is only the week's doesn't say how likely it is today
  const hint = [
    ofAll, chance && (!close || (week && !close.today)) ? chanceHint(chance) : '',
  ].filter(Boolean).join('\n');
  return (
    <td className={num ? 'num' : undefined}>
      <span className={`level ${of ? 'muted' : ''} ${toggle ? 'hideable' : ''} ${nearFrame(shown, week)}`} title={hint || undefined} onClick={toggle && ((e) => { e.stopPropagation(); toggle(); })}>
        {price}
        {chance && <small>{percentChance(week ? chance.week : chance.day)}</small>}
      </span>
    </td>
  );
}
