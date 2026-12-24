// eToro lists some assets more than once: MSTR.RTH (only regular hours), TSLA.24-7 (also weekends), AMC.EXT. In this app they are
// one asset, named like the 24/5 one. Orders, positions and waiting orders keep the instrument's own symbol: only that is traded.

/**
 * Shares whose plain letters are something else at eToro (T and CVX are coins) or aren't listed: theirs end in .US. From eToro's
 * list of all instruments of 2026-12-15 (every X.US share in the US without an X that is one), so never just strip the ending.
 */
const DOT_US = new Set(`CVX T SI ENS CNH JD M MDT MET AVT IP ABT FLR SNX AMP A FIS H VET PETS GMAB PSN NXT TOP HKD RTO KGS DIA CORN LABU LIT VT
SMIN CVI W ZEN CC ADI WELL STX TRU GRUB MIDD DG LTC ORA TEL WE SUI BIO TREE SXT ALT NOVNQ CAKE AR DCH BN BSX CLF CWK EGP AUDA FR FUN GFI JE MED
MPLX MT POLY PUMP SAFE SOL SRG UL BTG SEB RPC SD HUYA TEN NMR NEWT DASH STLA SF AKA GOGL AGR CS BBVA BP STM VIV FIW TEM APE ZK FOX G OGN AVNT
NEO SKY IPO1 VVV RARE COMP BAND ML BLND S LPLA WRB IVZ HCP VOYA NSIT CALX STRL SNN AXS ACA PCT SSYS CCC GBX PRO GTX AIR MIR ESGR GNK OM TRN
ZETA MODN HT ONT GOLD MRC IQ RUSHB MOR KELYA YORW SSP DHIL NWPX LMNR AUDC ATOM BCH PAY TGS GRC SMP CBL BV MCS SEI SAR KODK QUAD FET TALK IAG
NG SAND OR FPE ILF PBW AOM RDW SUPV DLTH IAI ETHA CON BTC GNS IDR AERO MICC ALLT INR STRK QNT SMDS CTEC`.split(/\s+/));
/** 24/7 ones that aren't called like their asset (SP is SP Plus), or whose letters would be taken for a share (GOLD.US is one) */
const AROUND_THE_CLOCK: Record<string, string> = { SP: 'SPX500', GOLD: 'GOLD', CORN: 'CORN' };
/** Only listed as 24/7: they are assets of their own */
const ONLY_24_7 = new Set(['SKHYX', 'UNITREE', 'SHEIN', 'NSCALE', 'DR2', 'DR3']);
/** Two shares of the same name, where the one in .US is dead */
const NOT_DOT_US = new Set(['COHR']);

// A hyphen only before a class of shares (BF-B): AAPL-MSTR.RTH is a formula
const VARIANT = /^([A-Z0-9&]+(?:\.[A-Z0-9]+|-[A-Z])?)\.(RTH|EXT|24-7)$/i;
/** Within formulas and typed text */
const IN_TEXT = /(?<![A-Z0-9._:!&])[A-Z0-9&]+(?:\.[A-Z0-9]+)?\.(?:RTH|EXT|24-7)(?![A-Z0-9_])/gi;
const LABELS: Record<string, string> = { RTH: 'RTH', EXT: 'EXT', '24-7': '24/7' };
const HINTS: Record<string, string> = { RTH: 'Trades only in regular trading hours', EXT: 'A separate listing for extended hours', '24/7': 'Trades around the clock, also at weekends' };

/** The letters and the kind of what is written like a variant */
export function variantParts(symbol: string): { base: string; label: string } | null {
  const [, letters, ending] = VARIANT.exec(symbol) ?? [];
  return letters ? { base: letters.toUpperCase(), label: LABELS[ending.toUpperCase()] } : null;
}

/** What was looked up by hand where the rule of server/clashes.ts can't tell. null = it can. */
export function reviewedAsset(symbol: string): string | null {
  const parts = variantParts(symbol);
  if (!parts) return null;
  const { base, label } = parts;
  if (label === '24/7' && ONLY_24_7.has(base)) return symbol.toUpperCase();
  if (label === '24/7' && Object.hasOwn(AROUND_THE_CLOCK, base)) return AROUND_THE_CLOCK[base];
  return NOT_DOT_US.has(base) ? base : null;
}

/** By the lists above, without what was found since */
export function builtInAsset(symbol: string): string {
  const parts = variantParts(symbol);
  return parts ? reviewedAsset(symbol) ?? (DOT_US.has(parts.base) ? `${parts.base}.US` : parts.base) : symbol;
}

/** Found by the service's slow check since the lists were made (server/clashes.ts): by the variant's symbol. Itself = an asset of its own. */
let learned: Record<string, string> = {};

function variantOf(symbol: string): { asset: string; label: string } | null {
  const parts = variantParts(symbol);
  if (!parts) return null;
  const upper = symbol.toUpperCase();
  const asset = Object.hasOwn(learned, upper) ? learned[upper] : builtInAsset(symbol);
  return asset.toUpperCase() === upper ? null : { asset, label: parts.label };
}

const known = new Map<string, { asset: string; label: string } | null>();
/** Asked for in every row of the history and with every price update */
function cached(symbol: string) {
  if (!known.has(symbol)) known.set(symbol, variantOf(symbol));
  return known.get(symbol)!;
}

/** The page and the service each have their own copy. true = it changed. */
export function learnAssets(found: Record<string, string>): boolean {
  if (JSON.stringify(found) === JSON.stringify(learned)) return false;
  learned = { ...found };
  known.clear();
  return true;
}

/** The ticker that a chart, list or sum of this asset has */
export const assetOf = (symbol: string) => cached(symbol)?.asset ?? symbol;
/** RTH, EXT or 24/7 for a trade in one of those. null = the normal one. */
export const sessionLabel = (symbol: string) => cached(symbol)?.label ?? null;
export const sessionHint = (label: string) => HINTS[label] ?? '';
/** A ticker, or a formula, with only assets in it */
export const asAssets = (text: string) => (VARIANT.test(text) ? assetOf(text) : text.replace(IN_TEXT, (s) => assetOf(s)));

/** What the variants of an asset would be called */
export function variantNames(asset: string): string[] {
  const symbol = asset.toUpperCase();
  const base = symbol.endsWith('.US') && DOT_US.has(symbol.slice(0, -3)) ? symbol.slice(0, -3) : symbol;
  const aliases = Object.keys(AROUND_THE_CLOCK).filter((b) => AROUND_THE_CLOCK[b] === symbol);
  const built = [...new Set([base, ...aliases])].flatMap((b) => Object.keys(LABELS).map((kind) => `${b}.${kind}`));
  return [...new Set([...built, ...Object.keys(learned).filter((s) => learned[s] === symbol)])].filter((s) => assetOf(s) === symbol);
}
