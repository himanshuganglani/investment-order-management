import express, { Express } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { AppConfig, loadConfig } from './config';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { Logger, responseTime } from './middleware/timing';
import { InMemoryOrderRepository, OrderRepository } from './repository/orderRepository';
import { ordersRouter } from './routes/orders';
import { ExecutionGateway } from './services/executionGateway';
import { Clock, OrderService } from './services/orderService';

export interface AppDeps {
  config?: AppConfig;
  repo?: OrderRepository;
  clock?: Clock;
  logger?: Logger;
  gateway?: ExecutionGateway;
  service?: OrderService;
}

export function buildService(deps: AppDeps = {}): OrderService {
  const config = deps.config ?? loadConfig();
  return new OrderService(deps.repo ?? new InMemoryOrderRepository(), config, deps.clock, deps.gateway);
}

export function createApp(deps: AppDeps = {}): Express {
  const config = deps.config ?? loadConfig();
  const logger = deps.logger ?? console;
  const service = deps.service ?? buildService(deps);

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(responseTime(logger));
  if (config.rateLimitPerMinute > 0) {
    app.use(
      rateLimit({
        windowMs: 60_000,
        limit: config.rateLimitPerMinute,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (_req, res) => {
          res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests, slow down' } });
        },
      }),
    );
  }
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use('/api/v1/orders', ordersRouter(service));

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
