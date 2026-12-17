import Decimal from 'decimal.js';
import { Dec } from '../../../../shared/domain/money';
import { Finding, LineAuditContext, Severity } from '../audit.types';

export function lineFinding(
  ctx: LineAuditContext,
  ruleCode: string,
  severity: Severity,
  message: string,
  calculation: Record<string, unknown>,
  impact: Decimal | null,
): Finding {
  return {
    subjectType: 'INVOICE_LINE',
    subjectKey: ctx.line.lineKey,
    ruleCode,
    severity,
    message,
    calculation: {
      miroDoc: ctx.line.miroDoc,
      boletimId: ctx.line.boletimId,
      movementType: ctx.line.movementType,
      issueDate: ctx.line.issueDate,
      ...calculation,
    },
    financialImpact: impact === null ? null : Dec.toMoneyString(impact),
  };
}
