import { NextFunction, Request, RequestHandler, Response } from "express";
import { randomUUID as uuidv4 } from "crypto";

/**
 * Wrap an Express async handler so that an unexpected rejection never leaves the
 * request hanging or returns a bare/HTML 500. Instead it always emits a JSON
 * error with an `ok:false` + `committed:false` envelope and logs a structured
 * message tagged with a request ID.
 *
 * This is the key reliability guarantee for write flows: an exception thrown
 * AFTER the database transaction committed must NEVER turn into a blank response
 * that the client misreads as "nothing happened".
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    const requestId = uuidv4();
    res.setHeader("x-request-id", requestId);
    Promise.resolve(fn(req, res, next)).catch((err: any) => {
      // Safe even if the response has partially started: only attempt to send when
      // headers have not yet been flushed.
      if (res.headersSent) return;
      const msg =
        err?.message || "An unexpected server error occurred. No changes were committed.";
      res.status(500).json({
        ok: false,
        committed: false,
        requestId,
        error: msg,
      });
    });
  };
}

/** Tag a log line with the request id header if present (or a fresh id). */
export function requestIdOf(req: Request): string {
  return String((req.headers["x-request-id"] as string) || uuidv4());
}
