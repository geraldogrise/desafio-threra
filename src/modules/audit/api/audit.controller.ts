import { Controller, DefaultValuePipe, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { parseAsOf } from '../../../shared/http/iso-date.pipe';
import { AuditService } from '../application/audit.service';

@ApiTags('audit')
@Controller('audits')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Post('contracts/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Audita um contrato (idempotente; serializado por contrato)' })
  run(@Param('id') id: string) {
    return this.audit.auditContract(id, 'api');
  }

  @Post('run-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Audita todos os contratos (paralelismo limitado)' })
  runAll() {
    return this.audit.auditAll('api');
  }

  @Get('contracts/:id/preview')
  @ApiOperation({ summary: 'Resultado completo do motor (memória de cálculo por linha) sem persistir' })
  @ApiQuery({ name: 'asOf', required: false })
  preview(@Param('id') id: string, @Query('asOf') asOf?: string) {
    return this.audit.preview(id, parseAsOf(asOf));
  }

  @Get('findings')
  @ApiOperation({ summary: 'Lista exceções de auditoria' })
  @ApiQuery({ name: 'contractId', required: false })
  @ApiQuery({ name: 'severity', required: false, enum: ['INFO', 'WARNING', 'CRITICAL'] })
  @ApiQuery({ name: 'status', required: false, enum: ['OPEN', 'RESOLVED_BY_REAUDIT'] })
  @ApiQuery({ name: 'ruleCode', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 200 })
  @ApiQuery({ name: 'offset', required: false, type: Number, example: 0 })
  findings(
    @Query('contractId') contractId?: string,
    @Query('severity') severity?: string,
    @Query('status') status?: string,
    @Query('ruleCode') ruleCode?: string,
    @Query('limit', new DefaultValuePipe(200), ParseIntPipe) limit = 200,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset = 0,
  ) {
    return this.audit.listFindings({ contractId, severity, status, ruleCode, limit: Math.min(limit, 1000), offset });
  }
}
