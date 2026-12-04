import { buildService, createApp } from './app';
import { loadConfig } from './config';
import { OrderScheduler } from './services/scheduler';

const config = loadConfig();
const service = buildService({ config });
const app = createApp({ config, service });
const scheduler = new OrderScheduler(service, config.schedulerIntervalMs, console);

const server = app.listen(config.port, () => {
  console.log(
    `Order splitter listening on :${config.port} (quantity decimals: ${config.quantityDecimalPlaces}, default price: $${config.defaultPrice}, scheduler every ${config.schedulerIntervalMs}ms)`,
  );
  scheduler.start();
});

const shutdown = (signal: string) => {
  console.log(`${signal} received, shutting down`);
  scheduler.stop();
  server.close(() => process.exit(0));
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
