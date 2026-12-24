import type { EtoroAlert, EtoroNotification } from '../shared/types';
import type { Broker } from './broker';
import { reachedAlerts } from './etoro';
import type { Store } from './store';

const JUST_NOW = 2 * 60_000;
const A_DAY = 24 * 3600_000;

/** Watches eToro's notifications, and among them for price alerts that were reached. The alerts themselves are set on eToro. */
export class EtoroAlerts {
  /** Why the last check failed */
  problem: string | null = null;
  /** All notifications, as of the last check that worked */
  latest: EtoroNotification[] = [];
  private checking = false;

  constructor(private broker: Broker, private store: Store) {}

  async check(now = Date.now()) {
    if (!(this.broker.notifications || this.broker.reachedAlerts) || this.checking) return;
    this.checking = true;
    try {
      let reached;
      if (this.broker.notifications) {
        this.latest = await this.broker.notifications();
        reached = reachedAlerts(this.latest);
      } else reached = await this.broker.reachedAlerts!();
      for (const { unread, ...alert } of reached) {
        // While the app was off, the user may have seen it on eToro
        const age = now - alert.reached;
        this.store.addEtoroAlert(alert, !(age < JUST_NOW || (unread && age < A_DAY)));
      }
      this.problem = null;
    } catch (e) { this.problem = (e as Error).message; } finally { this.checking = false; }
  }

  unseen(): EtoroAlert[] { return this.store.unseenEtoroAlerts(); }
}
