import { type ArgumentsHost, Catch, HttpException } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import * as Sentry from "@sentry/node";

/**
 * Error reporting (NFR-SEC-12). Off unless SENTRY_DSN is set. Request bodies, query strings
 * and auth headers are stripped before anything leaves: they can carry OTP codes, PINs and
 * tokens (NFR-SEC-06).
 */
export function initSentry(dsn: string | undefined, environment: string): boolean {
  if (!dsn) return false;
  Sentry.init({
    dsn,
    environment,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: scrub,
  });
  return true;
}

export function scrub<E extends Sentry.ErrorEvent>(event: E): E {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (event.request.headers) {
      for (const h of Object.keys(event.request.headers)) {
        if (/^(authorization|cookie|x-gate-device|x-paystack-signature|x-termii-signature)$/i.test(h)) delete event.request.headers[h];
      }
    }
  }
  delete event.user;
  return event;
}

/** Reports unexpected errors (5xx and non-HTTP) and then answers as Nest normally would. */
@Catch()
export class SentryFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500) Sentry.captureException(exception);
    super.catch(exception, host);
  }
}
