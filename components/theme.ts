export type Theme = 'dark' | 'light';
/** Also read by the script in app/layout.tsx, before the page is shown */
export const THEME_KEY = 'etoro-trading-theme';

/** Colours of everything drawn on the chart. The rest of the page uses the variables in globals.css. */
export const CHART_COLORS = {
  dark: { background: '#11151c', text: '#aab4c5', line: '#2a3140', grid: '#1b212c', box: '#222b3b', auto: '#ffffff', sma: '#f5d442' },
  // A slightly deeper yellow, as the bright one can't be seen on white
  light: { background: '#ffffff', text: '#44506a', line: '#cdd4e0', grid: '#eef1f5', box: '#e4e9f2', auto: '#000000', sma: '#e6b800' },
};
/** "auto" and "theme:grid" depend on the theme */
export const resolveColor = (color: string, theme: Theme) => (color === 'auto' ? CHART_COLORS[theme].auto : color.startsWith('theme:') ? CHART_COLORS[theme][color.slice(6) as 'grid' | 'sma'] : color);
/** As "#rrggbbaa" */
export const withOpacity = (color: string, opacity: number, theme: Theme) => resolveColor(color, theme) + Math.round(Math.min(100, Math.max(0, opacity)) * 2.55).toString(16).padStart(2, '0');

/** The darkest of a watchlist row's backgrounds in light mode (a selected row: --on in globals.css) */
const DARKEST_LIGHT_ROW = '#cfe0fb';
const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/**
 * A chart's colour as text in the watchlist's light mode: as much darker as it needs for 4.5 : 1 on every row. Its hue and
 * saturation (HSL) stay, or orange would turn brown.
 */
export function readableOnLight(color: string): string {
  const limit = (luminance(channels(DARKEST_LIGHT_ROW)) + 0.05) / 4.5 - 0.05;
  const rgb = channels(color);
  const [max, min] = [Math.max(...rgb), Math.min(...rgb)];
  const light = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(2 * light - 1));
  for (let percent = 100; percent >= 0; percent--) {
    const l = (light * percent) / 100;
    const spread = saturation * (1 - Math.abs(2 * l - 1));
    const bytes = rgb.map((x) => Math.round((l + (max === min ? 0 : ((x - (max + min) / 2) / (max - min)) * spread)) * 255));
    if (luminance(bytes.map((x) => x / 255)) <= limit) return `#${bytes.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  }
  return '#000000';
}

/** Black or white, whichever is easier to read on this colour ("#rrggbb") */
export function textOn(color: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 165 ? '#000000' : '#ffffff';
}
