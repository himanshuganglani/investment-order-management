import { buildService, createApp } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const service = buildService({ config });
const app = createApp({ config, service });

const server = app.listen(config.port, () => {
  console.log(
    `Order splitter listening on :${config.port} (quantity decimals: ${config.quantityDecimalPlaces}, default price: $${config.defaultPrice})`,
  );
});

const shutdown = (signal: string) => {
  console.log(`${signal} received, shutting down`);
  server.close(() => process.exit(0));
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
