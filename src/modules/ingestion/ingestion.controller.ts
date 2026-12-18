import { Controller, Get, HttpCode, ParseBoolPipe, DefaultValuePipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { DatabaseService } from '../../infra/database/database.service';
import { AuditService } from '../audit/application/audit.service';
import { IngestionService } from './ingestion.service';

@ApiTags('ingestion')
@Controller('ingestion')
export class IngestionController {
  constructor(
    private readonly ingestion: IngestionService,
    private readonly audit: AuditService,
    private readonly db: DatabaseService,
  ) {}

  @Post('run')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Ingere as tabelas de origem (idempotente/incremental) e opcionalmente reaudita contratos alterados',
  })
  @ApiQuery({ name: 'audit', required: false, type: Boolean })
  async run(@Query('audit', new DefaultValuePipe(true), ParseBoolPipe) audit: boolean) {
    const report = await this.ingestion.run();
    const audits = audit
      ? await Promise.all(report.changedContracts.map((id) => this.audit.auditContract(id, 'ingestion')))
      : [];
    return { report, audits };
  }

  @Get('rejections')
  @ApiOperation({ summary: 'Linhas da origem rejeitadas na ingestão, com motivo' })
  async rejections() {
    return (await this.db.query('SELECT * FROM auditoria.ingestion_rejections ORDER BY rejection_id')).rows;
  }
}
