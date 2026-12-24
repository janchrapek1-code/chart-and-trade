import { Painter } from './paint';

/** A report at a bar (a fraction after the newest bar for one expected later), with what its hint says */
export interface EarningsMark { index: number; text: string; next: boolean }
export interface EarningsColors { past: string; next: string; line: string; lineWidth: number; dash: number[]; text: string; halo: string }

const RADIUS = 7;
const BOTTOM = 4;

/** E in a circle below the bars where a company reported its results, as on TradingView; its vertical line only under the mouse */
export class EarningsLayer extends Painter {
  private marks: EarningsMark[] = [];
  private hovered: { index: number; y: number } | null = null;
  private colors: EarningsColors | null = null;

  constructor() {
    super('top', ({ ctx, x, height, from, to }) => {
      const colors = this.colors;
      if (!colors) return;
      const y = height - BOTTOM - RADIUS;
      ctx.font = 'bold 9px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const m of this.marks) {
        if (m.index < from || m.index > to) continue;
        const px = x(m.index);
        if (px === null) continue;
        const color = m.next ? colors.next : colors.past;
        // Only with the mouse at the E
        if (this.hovered && Math.round(m.index) === this.hovered.index && this.hovered.y >= y - RADIUS - 6) {
          ctx.save();
          ctx.strokeStyle = colors.line;
          ctx.lineWidth = colors.lineWidth;
          ctx.setLineDash(colors.dash);
          ctx.beginPath();
          ctx.moveTo(Math.round(px) + 0.5, 0);
          ctx.lineTo(Math.round(px) + 0.5, y - RADIUS);
          ctx.stroke();
          ctx.restore();
          // The hint beside it, inside the pane
          ctx.save();
          ctx.font = '12px system-ui, sans-serif';
          const width = ctx.measureText(m.text).width;
          const left = Math.min(Math.max(4, px - width / 2), ctx.canvas.clientWidth - width - 70);
          ctx.textAlign = 'left';
          ctx.lineWidth = 3;
          ctx.strokeStyle = colors.halo;
          ctx.strokeText(m.text, left, y - RADIUS - 10);
          ctx.fillStyle = colors.text;
          ctx.fillText(m.text, left, y - RADIUS - 10);
          ctx.restore();
        }
        ctx.beginPath();
        ctx.arc(px, y, RADIUS, 0, 2 * Math.PI);
        if (m.next) {
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = color;
          ctx.stroke();
          ctx.fillStyle = color;
        } else {
          ctx.fillStyle = color;
          ctx.fill();
          ctx.fillStyle = '#ffffff';
        }
        ctx.fillText('E', px, y + 0.5);
      }
    });
  }

  set(marks: EarningsMark[], colors: EarningsColors) {
    this.marks = marks;
    this.colors = colors;
    this.refresh();
  }
  /** The bar under the mouse in the price pane, and the mouse's height there */
  hover(at: { index: number; y: number } | null) {
    const near = at && this.marks.some((m) => Math.round(m.index) === at.index) ? at : null;
    if (!near && !this.hovered) return;
    this.hovered = near;
    this.refresh();
  }
}
