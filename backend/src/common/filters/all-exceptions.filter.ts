import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';

/**
 * Uniform API error envelope, applied globally so every error (validation,
 * unauthorized, forbidden, not found, internal) is returned in one shape:
 *
 *   {
 *     statusCode: 400,
 *     code: "INTEGRATION_CORRELATION_MISMATCH",
 *     message: "..." | ["...", "..."],
 *     error: "Bad Request",
 *     path: "/api/v1/auth/login",
 *     timestamp: "..."
 *   }
 *
 * `code` is the stable machine-readable half of the envelope. Any handler may
 * supply its own by throwing `new XException({ code, message })`; framework
 * exceptions get a generic fallback derived from the status. Integration
 * contracts (ZAYROVI ↔ WHS) rely on this: a 409 must be distinguishable as
 * PURCHASE_CARD_CONTENT_CONFLICT without reading English prose.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error.';
    let error = 'Internal Server Error';
    // Stable machine-readable code. Integration contracts (ZAYROVI ↔ WHS) carry
    // their business outcome in headers/body codes, not in prose: a sender that
    // sees 409 must be able to tell PURCHASE_CARD_CONTENT_CONFLICT apart from any
    // other conflict without parsing English. Throwing `{ code, message }` has
    // always been the convention in the integration layer, but this filter used
    // to drop `code` on the floor — so senders only ever received free text.
    let code: string | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
      } else if (typeof res === 'object' && res !== null) {
        const r = res as any;
        message = r.message ?? exception.message;
        error = r.error ?? exception.message;
        if (typeof r.code === 'string' && r.code.length > 0) code = r.code;
      }
      if (!code) code = httpStatusToCode(status);
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      // Surface schema-drift clearly instead of a blind 500. P2021 = missing
      // table, P2022 = missing column: the deployed code is newer than the
      // database schema (migrations not applied / half-applied).
      if (exception.code === 'P2021' || exception.code === 'P2022') {
        message =
          'Database schema is out of date (missing table/column). ' +
          'Run migrations / redeploy.';
        error = 'Schema Drift';
        code = 'DATABASE_SCHEMA_DRIFT';
      } else {
        code = exception.code;
      }
      this.logger.error(
        `Prisma ${exception.code} on ${request.method} ${request.url}: ${exception.message}`,
      );
    } else if (exception instanceof Error) {
      this.logger.error(
        `Unhandled error on ${request.method} ${request.url}: ${exception.message}`,
        exception.stack,
      );
      code = 'INTERNAL_ERROR';
    } else {
      this.logger.error(
        `Unhandled non-Error exception on ${request.method} ${request.url}: ${String(exception)}`,
      );
      code = 'INTERNAL_ERROR';
    }

    response.status(status).json({
      statusCode: status,
      ...(code ? { code } : {}),
      message,
      error,
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}

/**
 * Fallback codes for exceptions thrown by the framework itself (guards,
 * validation pipes, Nest's built-in 404) so the envelope's shape does not
 * depend on which layer rejected the request.
 */
function httpStatusToCode(status: number): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return 'BAD_REQUEST';
    case HttpStatus.UNAUTHORIZED:
      return 'UNAUTHORIZED';
    case HttpStatus.FORBIDDEN:
      return 'FORBIDDEN';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'CONFLICT';
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return 'UNPROCESSABLE_ENTITY';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'TOO_MANY_REQUESTS';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED';
  }
}
