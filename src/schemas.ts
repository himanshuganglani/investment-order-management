import Decimal from "decimal.js";
import { z } from "zod";

const symbolSchema = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z][A-Z0-9.-]{0,9}$/, "Invalid ticker symbol"));

/** Accepts a number or a numeric string; value must be > 0 with at most `maxDp` decimals. */
const positiveDecimal = (maxDp: number, max: number) =>
  z
    .union([
      z.number(),
      z.string().regex(/^\d+(\.\d+)?$/, "Must be a numeric value"),
    ])
    .transform((v, ctx) => {
      if (typeof v === "string") {
        const decimalPlaces = v.includes(".")
          ? (v.split(".", 2)[1]?.length ?? 0)
          : 0;
        const decimal = new Decimal(v);
        if (decimalPlaces > maxDp) {
          ctx.addIssue({
            code: "custom",
            message: `At most ${maxDp} decimal places allowed`,
          });
          return z.NEVER;
        }
        return decimal.toNumber();
      }
      return v;
    })
    .pipe(
      z
        .number()
        .finite()
        .positive("Must be greater than 0")
        .max(max, `Must not exceed ${max}`)
        .refine(
          (n) => new Decimal(n).decimalPlaces() <= maxDp,
          `At most ${maxDp} decimal places allowed`,
        ),
    );

const holdingSchema = z.object({
  symbol: symbolSchema,
  weight: positiveDecimal(4, 100),
});

export const createOrderSchema = z
  .object({
    orderType: z.enum(["BUY", "SELL"]),
    amount: positiveDecimal(2, 1_000_000_000),
    holdings: z
      .array(holdingSchema)
      .min(1, "At least one holding is required")
      .max(500),
    prices: z.record(symbolSchema, positiveDecimal(6, 10_000_000)).optional(),
  })
  .strict()
  .superRefine((req, ctx) => {
    const seen = new Set<string>();
    req.holdings.forEach((h, i) => {
      if (seen.has(h.symbol)) {
        ctx.addIssue({
          code: "custom",
          path: ["holdings", i, "symbol"],
          message: `Duplicate symbol ${h.symbol}`,
        });
      }
      seen.add(h.symbol);
    });
    const sum = req.holdings.reduce(
      (acc, h) => acc.plus(h.weight),
      new Decimal(0),
    );
    if (!sum.equals(100)) {
      ctx.addIssue({
        code: "custom",
        path: ["holdings"],
        message: `Weights must sum to 100, got ${sum.toString()}`,
      });
    }
  });

export const listOrdersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  orderType: z.enum(["BUY", "SELL"]).optional(),
  symbol: symbolSchema.optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
