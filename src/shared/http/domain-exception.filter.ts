import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { InvalidDateError } from '../domain/iso-date';
import { DomainError, ValidationError } from '../errors/domain-errors';

const STATUS: Record<string, number> = {
  NOT_FOUND: HttpStatus.NOT_FOUND,
  CONFLICT: HttpStatus.CONFLICT,
  VALIDATION: HttpStatus.UNPROCESSABLE_ENTITY,
};

/** Traduz erros de domínio para HTTP sem acoplar o domínio ao framework. */
@Catch(DomainError, InvalidDateError)
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DomainExceptionFilter.name);

  catch(err: DomainError | InvalidDateError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const code = err instanceof DomainError ? err.code : 'VALIDATION';
    const status = STATUS[code] ?? HttpStatus.BAD_REQUEST;
    if (status >= 500) this.logger.error(err.message, err.stack);
    res.status(status).json({
      statusCode: status,
      error: code,
      message: err.message,
      ...(err instanceof ValidationError && err.details ? { details: err.details } : {}),
    });
  }
}
