import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ArgumentsHost } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';

/**
 * The API error envelope is a contract, not cosmetic output.
 *
 * ZAYROVI sends Purchase Cards and decides what to do next from the *code*:
 * a 409 PURCHASE_CARD_CONTENT_CONFLICT means "stop and escalate, the sender and
 * WHS disagree about card content", while a generic 409 is ambiguous. The filter
 * used to drop `code` entirely, so these tests lock the behaviour down.
 */
describe('AllExceptionsFilter — machine-readable error envelope', () => {
  function run(exception: unknown, url = '/api/v1/integrations/purchase-cards') {
    const json = jest.fn<void, [Record<string, unknown>]>();
    const status = jest.fn<{ json: typeof json }, [number]>(() => ({ json }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ method: 'POST', url }),
      }),
    } as unknown as ArgumentsHost;
    new AllExceptionsFilter().catch(exception, host);
    expect(status).toHaveBeenCalledTimes(1);
    return { status: status.mock.calls[0][0], body: json.mock.calls[0][0] };
  }

  it('preserves a domain code thrown by a handler', () => {
    const { status, body } = run(
      new ConflictException({
        code: 'PURCHASE_CARD_CONTENT_CONFLICT',
        message: 'This Purchase Card ID was already received with different content.',
      }),
    );
    expect(status).toBe(HttpStatus.CONFLICT);
    expect(body.code).toBe('PURCHASE_CARD_CONTENT_CONFLICT');
    expect(body.message).toContain('already received');
    expect(body.statusCode).toBe(409);
    expect(body.path).toBe('/api/v1/integrations/purchase-cards');
    expect(typeof body.timestamp).toBe('string');
  });

  it('preserves 404 domain codes used by the intake contract', () => {
    const { status, body } = run(
      new NotFoundException({
        code: 'DESTINATION_WAREHOUSE_NOT_FOUND',
        message: 'Destination warehouse is missing or inactive.',
      }),
    );
    expect(status).toBe(HttpStatus.NOT_FOUND);
    expect(body.code).toBe('DESTINATION_WAREHOUSE_NOT_FOUND');
  });

  it('preserves 400 domain codes used by header validation', () => {
    const { status, body } = run(
      new BadRequestException({
        code: 'IDEMPOTENCY_KEY_MISMATCH',
        message: 'Idempotency-Key must be the stable key for this Purchase Card ID.',
      }),
    );
    expect(status).toBe(HttpStatus.BAD_REQUEST);
    expect(body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
  });

  it('falls back to a status-derived code for framework exceptions', () => {
    const { body } = run(new UnauthorizedException());
    expect(body.code).toBe('UNAUTHORIZED');
    expect(body.statusCode).toBe(401);
  });

  it('never leaks an internal code for unexpected errors', () => {
    const { status, body } = run(new Error('connection reset by peer'));
    expect(status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).toBe('Internal server error.');
  });

  it('keeps a string response body working', () => {
    const { body } = run(new BadRequestException('plain string'));
    expect(body.message).toBe('plain string');
    expect(body.code).toBe('BAD_REQUEST');
  });
});
