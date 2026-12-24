/**
 * Names of US indices that the user knows from TradingView, instead of eToro's. Only what is shown and typed: everything that is kept
 * or sent (lists, drawings, orders, formulas) has eToro's. SPX is a coin there, SPX6900, so that is shown with its full name.
 * Some commodities and crypto market caps have shorter names (the user's wish), with the same endings (.YF, .FUT, .CAP, .FEB27).
 */
const SHOWN: Record<string, string> = { DJ30: 'DJI', SPX500: 'SPX', NSDQ100: 'NDQ', RTY: 'RUT', SPX: 'SPX6900' };
/** Only before these endings, so that a name such as Carbon Emissions stays. NATGAS is also a ticker by itself. */
const SHORTER: [etoro: string, shown: string, ending: string][] = [
  ['NATGAS', 'NG', ''], ['NATGAS', 'NG', '.YF'], ['EuroNatGas', 'TTF', '.FUT'], ['POWER', 'PWR', '.FUT'], ['COCOA', 'CC', '.FUT'], ['Carbon', 'CO2', '.FUT'],
  ['TOTAL3', 'TOT3', '.CAP'], ['TOTALES', 'TOT', '.CAP'],
];
/** eToro's monthly gas futures, NatGas.FEB27 */
const MONTHS = /(?<![A-Za-z0-9._:!&])(NatGas|NG)(?=\.(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d\d(?![A-Za-z0-9]))/gi;
const TYPED = Object.fromEntries(Object.entries(SHOWN).map(([etoro, shown]) => [shown, etoro]));
/** Whole tickers only, not a part of SP:SPX, NDQ.ASX or SPXUP.YF */
const words = (names: Record<string, string>, flags: string) => new RegExp(`(?<![A-Z0-9._:!&])(?:${Object.keys(names).join('|')})(?![A-Z0-9_:!&]|\\.[A-Z0-9])`, flags);
const [FROM_ETORO, FROM_USER] = [words(SHOWN, 'g'), words(TYPED, 'gi')];
/** A stem before its ending, as a whole ticker */
const stem = (name: string, ending: string) => new RegExp(`(?<![A-Za-z0-9._:!&])${name}(?=${ending.replace('.', '\\.')}(?![A-Za-z0-9_:!&]|\\.[A-Za-z0-9]))`, 'gi');
const [TO_SHORT, FROM_SHORT] = [SHORTER.map(([etoro, shown, ending]) => [stem(etoro, ending), shown] as const), SHORTER.map(([etoro, shown, ending]) => [stem(shown, ending), etoro] as const)];
// Only as eToro or a formula writes it: "Carbon.fut" in a text is nobody's ticker, "natural gas" none either
const shorten = (text: string) => SHORTER.reduce((out, [etoro, , ending], i) => out.replace(TO_SHORT[i][0], (found) => (found === etoro || found === etoro.toUpperCase() ? TO_SHORT[i][1] : found)), text).replace(MONTHS, (found) => (found === 'NatGas' || found === 'NATGAS' ? 'NG' : found));
const lengthen = (text: string) => FROM_SHORT.reduce((out, [from, etoro]) => out.replace(from, etoro), text).replace(MONTHS, 'NatGas');

/** A ticker, a formula or a text with eToro's names, as it is shown. Not for what was translated already: SPX would become the coin. */
export const shownTicker = (text: string | null | undefined) => shorten((text ?? '').replace(FROM_ETORO, (t) => SHOWN[t]));
/** The name of an instrument, with the shown tickers of indices in it. SPX stays: in names it is a company (SPX Technologies). */
export const shownName = (name: string) => shorten(name.replace(FROM_ETORO, (t) => (t === 'SPX' ? t : SHOWN[t])));
/** What the user typed, with eToro's names. Those can be typed too, except SPX. */
export const typedTicker = (text: string) => lengthen(text.replace(FROM_USER, (t) => TYPED[t.toUpperCase()]));
/** eToro's names of those whose shown name begins like this */
export const renamed = (text: string) => (text.length < 2 ? [] : [
  ...Object.keys(SHOWN).filter((s) => SHOWN[s].startsWith(text.toUpperCase())),
  // NG.YF and the market caps aren't eToro's: the search for outside tickers finds them
  ...SHORTER.filter(([, shown, ending]) => ending !== '.YF' && ending !== '.CAP' && `${shown}${ending}`.startsWith(text.toUpperCase())).map(([etoro, , ending]) => `${etoro}${ending}`),
]);
