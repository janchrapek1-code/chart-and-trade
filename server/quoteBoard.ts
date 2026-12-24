import type { Instrument, MarketQuote } from '../shared/types';

const FRESH = 1500;
const KEEP = 10_000;

/** Everything that needs prices (open browser tabs, alarms) shares one request to the broker */
export class QuoteBoard {
  private wanted = new Map<string, { instrument: Instrument; until: number }>();
  private cache: { at: number; symbols: Set<string>; value: Promise<MarketQuote[]> } | null = null;

  constructor(private load: (instruments: Instrument[]) => Promise<MarketQuote[]>) {}

  get = async (instruments: Instrument[]): Promise<MarketQuote[]> => {
    if (!instruments.length) return [];
    const now = Date.now();
    for (const instrument of instruments) this.wanted.set(instrument.symbol, { instrument, until: now + KEEP });
    if (!this.cache || now - this.cache.at > FRESH || instruments.some((i) => !this.cache!.symbols.has(i.symbol))) {
      for (const [symbol, w] of this.wanted) if (w.until < now) this.wanted.delete(symbol);
      this.cache = { at: now, symbols: new Set(this.wanted.keys()), value: this.load([...this.wanted.values()].map((w) => w.instrument)) };
    }
    const symbols = new Set(instruments.map((i) => i.symbol));
    return (await this.cache.value).filter((q) => symbols.has(q.symbol));
  };
}
