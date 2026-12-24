'use client';

import { useEffect, useRef, useState } from 'react';
import { COLLAR, collarEnded, type SpxLevels } from '@/shared/spx';
import { parseNumber } from './fields';

const PRICES = { gamma: 'Gamma (dotted orange)', call: 'JPM collar: call', put: 'JPM collar: put', lowerPut: 'JPM collar: lower put' } as const;
type PriceKey = keyof typeof PRICES;

/** The levels from the options market. No source was found that the app may read by itself, so they are entered. */
export default function SpxDialog({ levels, onSave, onClose }: { levels: SpxLevels; onSave: (next: SpxLevels) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(() => Object.fromEntries((Object.keys(PRICES) as PriceKey[]).map((k) => [k, String(levels[k] ?? '')])) as Record<PriceKey, string>);
  const [[from, until], setDates] = useState([levels.from, levels.until]);
  useEffect(() => { if (!dialog.current!.open) dialog.current!.showModal(); }, []);
  const numbers = Object.fromEntries((Object.keys(PRICES) as PriceKey[]).map((k) => [k, parseNumber(text[k])])) as Record<PriceKey, number | undefined>;
  const problem = Object.values(numbers).some((n) => n !== undefined && !(n > 0)) ? 'Levels must be above zero.' : !from || !until || from > until ? 'The collar must end after it begins.' : null;
  const save = () => {
    if (problem) return;
    onSave({ ...numbers, gammaAt: numbers.gamma === undefined ? undefined : numbers.gamma === levels.gamma ? levels.gammaAt : Math.floor(Date.now() / 1000), from, until });
    dialog.current!.close();
  };
  return (
    <dialog ref={dialog} className="tickers margin" aria-label="S&P 500 levels" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <form className="tickers-body levels-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="panel-head">
          <h2>S&amp;P 500 levels</h2>
          <button type="button" className="plain" aria-label="Close" onClick={() => dialog.current!.close()}>✕</button>
        </div>
        {(Object.keys(PRICES) as PriceKey[]).map((k) => (
          <label key={k}>{PRICES[k]}<input inputMode="decimal" placeholder="none" value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} /></label>
        ))}
        <label>Collar from<input type="date" value={from} onChange={(e) => setDates([e.target.value, until])} /></label>
        <label>Collar until<input type="date" value={until} onChange={(e) => setDates([from, e.target.value])} /></label>
        {problem && <p className="problem" role="alert">{problem}</p>}
        {collarEnded(levels) && <p className="warn">The collar ended on {levels.until}, so its lines are no longer drawn. JPMorgan sets new strikes on the last trading day of each quarter.</p>}
        <p className="muted">
          The app can&apos;t read these by itself. Gamma is the price at which dealers&apos; hedging turns from calming the market to moving it more (“zero gamma” or “gamma flip”); enter it from where you follow it, for example <a href="https://spotgamma.com/spx-gex-levels-today/" target="_blank" rel="noopener noreferrer">SpotGamma&apos;s free page</a>, updated each trading day before the open.
          The collar of 30 September to 31 December 2026 (8105, 7290, 6150) is from <a href="https://www.tradingview.com/script/IwGynP3T-JPM-Collar-Levels-SPX/" target="_blank" rel="noopener noreferrer">a TradingView script</a>; another site estimates 8040, 7250 and 6110, and the fund&apos;s own report comes later.
        </p>
        <div className="set margin-actions">
          <button type="button" onClick={() => { setText({ ...text, call: String(COLLAR.call), put: String(COLLAR.put), lowerPut: String(COLLAR.lowerPut) }); setDates([COLLAR.from, COLLAR.until]); }}>Published collar</button>
          <button className="primary" disabled={!!problem}>Save</button>
        </div>
      </form>
    </dialog>
  );
}
