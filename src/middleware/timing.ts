import { NextFunction, Request, Response } from "express";
import onHeaders from "on-headers";

export type Logger = Pick<Console, "log" | "error">;

/** Measures request duration in ms, exposes it as X-Response-Time and logs it to the console. */
export function responseTime(logger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const start = process.hrtime.bigint();
    const elapsedMs = (): number =>
      Number(process.hrtime.bigint() - start) / 1e6;

    onHeaders(res, () => {
      res.setHeader("X-Response-Time", `${elapsedMs().toFixed(2)}ms`);
    });
    res.on("finish", () => {
      logger.log(
        `${req.method} ${req.originalUrl} ${res.statusCode} ${elapsedMs().toFixed(2)}ms`,
      );
    });
    next();
  };
}
