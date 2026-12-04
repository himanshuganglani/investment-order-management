import { Logger } from '../middleware/timing';
import { OrderService } from './orderService';

/** Polls for due orders and hands them to the service. Single in-process instance (PoC). */
export class OrderScheduler {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly service: OrderService,
    private readonly intervalMs: number,
    private readonly logger: Logger,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One scheduling pass. Skipped if the previous pass is still running. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const count = await this.service.processDueOrders();
      if (count > 0) this.logger.log(`scheduler: processed ${count} due order(s)`);
      return count;
    } catch (err) {
      this.logger.error('scheduler: tick failed', err);
      return 0;
    } finally {
      this.running = false;
    }
  }
}
