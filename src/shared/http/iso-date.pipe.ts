import { PipeTransform } from '@nestjs/common';
import { IsoDate, IsoDates } from '../domain/iso-date';

/** Aceita 'YYYY-MM-DD' ou 'DD/MM/YYYY'; erro vira 422 via DomainExceptionFilter. */
export class IsoDatePipe implements PipeTransform<string | undefined, IsoDate | undefined> {
  constructor(private readonly required = true) {}

  transform(value: string | undefined): IsoDate | undefined {
    if (value === undefined || value === '') {
      if (this.required) return IsoDates.parse(value);
      return undefined;
    }
    return IsoDates.parse(value);
  }
}

export function parseAsOf(value?: string): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return IsoDates.parse(value) as never;
  return d;
}
