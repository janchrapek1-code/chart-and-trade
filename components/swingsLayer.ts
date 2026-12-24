import { Painter } from './paint';

/**
 * A swing at a bar: its price, whether it is a high (mark above) or a low (below), hollow while tentative. color = the W
 * icon's of that time, path = that icon (12 px square), lines = its hint, fakeout = a circle around it.
 */
export interface SwingMark { index: number; price: number; high: boolean; hollow?: boolean; color: string; path?: string; lines: string[]; fakeout?: boolean }

const SIZE = 4;
const GAP = 5;
/** Around a fakeout's triangle */
const RING = 8.5;
/** How near the mouse must be to a triangle for its hint */
const NEAR = 11;

/**
 * Small triangles at the weekly swing highs and lows that the watchlist's W column is worked out from, while that column is
 * shown (the user's wish): pointing down above a high, up below a low, in the colour of the W icon at that time, with a
 * circle where it was a fakeout; the page shows the icon and what it says in its tooltip box (the user's wishes, 2026-12-18).
 */
export class SwingsLayer extends Painter {
  private marks: SwingMark[] = [];
  private shown = false;
  /** Where the triangles' middles were drawn last, to find the one under the mouse */
  private centers: { m: SwingMark; y: number }[] = [];

  constructor() {
    super('top', ({ ctx, x, y, from, to }) => {
      this.centers = [];
      if (!this.shown) return;
      ctx.setLineDash([]);
      for (const m of this.marks) {
        if (m.index < from || m.index > to) continue;
        const [px, py] = [x(m.index), y(m.price)];
        if (px === null || py === null) continue;
        ctx.fillStyle = m.color;
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        // A circled one keeps its ring off the bar (the user's wish, 2026-12-18)
        const gap = m.fakeout ? RING + 3 - SIZE * 0.75 : GAP;
        const tip = m.high ? py - gap : py + gap;
        const base = m.high ? tip - SIZE * 1.5 : tip + SIZE * 1.5;
        ctx.moveTo(px, tip); ctx.lineTo(px - SIZE, base); ctx.lineTo(px + SIZE, base);
        ctx.closePath();
        if (m.hollow) ctx.stroke();
        else ctx.fill();
        const center = (tip + base) / 2;
        this.centers.push({ m, y: center });
        if (m.fakeout) {
          ctx.beginPath();
          ctx.lineWidth = 1.2;
          ctx.arc(px, center, RING, 0, 2 * Math.PI);
          ctx.stroke();
        }
      }
    });
  }

  set(marks: SwingMark[]) {
    this.marks = marks;
    this.shown = marks.length > 0;
    this.refresh();
  }
  /** The swing whose triangle is under the mouse (bar and height in the price pane): its hint comes before the chart's others (the user's wish, 2026-12-18) */
  markAt(index: number, y: number): SwingMark | null {
    return this.centers.find((c) => Math.round(c.m.index) === index && Math.abs(y - c.y) <= NEAR)?.m ?? null;
  }
}
