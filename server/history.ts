import type { ClosedPosition } from '../shared/types';
import type { Broker } from './broker';
import type { Store } from './store';

const DAY = 86_400_000;
/** Asking again for a few days before the newest saved close catches positions eToro lists late */
const OVERLAP_DAYS = 3;
/** Raised when closed positions get new fields, so that the whole history is downloaded once more (2 = stop loss and take profit) */
const FORMAT = '3';

/**
 * Closed positions with their fees. eToro's history leaves the fees out, but the order that opened a position says what
 * that cost. Closing costs about the same again, so twice that is the estimate. It has no overnight fees.
 */
export class History {
  /** Dollars per unit for opening, by position. null = the broker doesn't know (any more). */
  private known: Map<string, number | null>;
  private tried = new Map<string, number>();
  private filling = false;

  constructor(private broker: Broker, private store: Store, private pauseMs = 3000) {
    this.known = new Map(store.openingFees());
  }

  /**
   * Closed positions are kept in the database. The first time all of eToro's history is downloaded; after that only what closed
   * since a few days before the newest saved one, so older positions stay even if eToro stops listing them.
   */
  async list(): Promise<ClosedPosition[]> {
    const saved = this.store.closedPositions();
    const current = this.store.setting('history-format') === FORMAT;
    const since = saved.length && current ? new Date(Date.parse(saved[0].closed) - OVERLAP_DAYS * DAY).toISOString().slice(0, 10) : undefined;
    const fresh = await this.broker.history(since);
    this.store.saveClosedPositions(fresh);
    if (!current) this.store.saveSetting('history-format', FORMAT);
    const byId = new Map(saved.map((p) => [p.positionId, p]));
    for (const p of fresh) byId.set(p.positionId, p);
    const all = [...byId.values()].sort((a, b) => Date.parse(b.closed) - Date.parse(a.closed));
    if (!this.filling) void this.fill(all);
    return all.map((p) => {
      const perUnit = p.fees === null ? this.known.get(p.positionId) : undefined;
      return perUnit === undefined || perUnit === null ? p : { ...p, fees: 2 * perUnit * p.units, feesEstimated: true };
    });
  }

  /** One position at a time, slowly, because the broker limits the number of requests. What it says is kept for good. */
  private async fill(all: ClosedPosition[]) {
    if (!this.broker.openingFee) return;
    this.filling = true;
    for (const p of all) {
      if (p.fees !== null || !p.orderId || this.known.has(p.positionId) || Date.now() - (this.tried.get(p.positionId) ?? 0) < 3_600_000) continue;
      this.tried.set(p.positionId, Date.now());
      const found = await this.broker.openingFee(p.orderId, p.positionId).catch(() => undefined);
      // A new one that isn't found may still turn up; for an old one, the answer stays the same
      if (found || (found === null && Date.now() - Date.parse(p.closed) > 7 * DAY)) {
        const perUnit = found ? found.fee / found.units : null;
        this.known.set(p.positionId, perUnit);
        this.store.saveOpeningFee(p.positionId, perUnit);
      }
      await new Promise((r) => setTimeout(r, this.pauseMs));
    }
    this.filling = false;
  }
}
