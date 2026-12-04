import { z } from 'zod';
import { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { createOrderSchema, listOrdersQuerySchema } from '../schemas';
import { OrderService } from '../services/orderService';

const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7E]+$/, 'Idempotency-Key must be 1-255 printable ASCII characters without spaces')
  .optional();

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

export function ordersRouter(service: OrderService): Router {
  const router = Router();

  // Create (split) an order for a model portfolio.
  router.post(
    '/',
    wrap(async (req, res) => {
      const input = createOrderSchema.parse(req.body);
      const key = idempotencyKeySchema.parse(req.header('Idempotency-Key'));
      const { order, replayed } = await service.createOrderIdempotent(input, key);
      if (replayed) res.setHeader('Idempotent-Replayed', 'true');
      res
        .status(replayed ? 200 : 201)
        .location(`${req.baseUrl}/${order.id}`)
        .json(order);
    }),
  );

  // Historic orders (newest first), paginated and filterable.
  router.get(
    '/',
    wrap(async (req, res) => {
      const query = listOrdersQuerySchema.parse(req.query);
      const { items, total } = await service.listOrders(query);
      res.json({ data: items, pagination: { total, limit: query.limit, offset: query.offset } });
    }),
  );

  // Cancel a SCHEDULED order. 409 if it has already executed / failed / been cancelled.
  router.post(
    '/:id/cancel',
    wrap(async (req, res) => {
      res.json(await service.cancelOrder(String(req.params.id)));
    }),
  );

  router.get(
    '/:id',
    wrap(async (req, res) => {
      res.json(await service.getOrder(String(req.params.id)));
    }),
  );

  return router;
}
