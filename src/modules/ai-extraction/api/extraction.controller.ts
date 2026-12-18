import { Body, Controller, DefaultValuePipe, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { NotFoundError } from '../../../shared/errors/domain-errors';
import { ExtractionService } from '../application/extraction.service';
import { ReviewService } from '../application/review.service';
import { PgExtractionStore } from '../infra/pg-extraction.store';
import { ApproveProposalDto, RejectProposalDto } from './review.dto';

@ApiTags('ai-extraction')
@Controller('extractions')
export class ExtractionController {
  constructor(
    private readonly extraction: ExtractionService,
    private readonly review: ReviewService,
    private readonly store: PgExtractionStore,
  ) {}

  @Post('process')
  @HttpCode(200)
  @ApiOperation({ summary: 'Processa a fila de documentos novos/alterados com a IA (gera propostas para revisão)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  process(@Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number) {
    return this.extraction.processPending(Math.min(limit, 200));
  }

  @Get('documents')
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['PENDING', 'PROCESSING', 'RETRY', 'EXTRACTED', 'FAILED', 'SUPERSEDED'],
  })
  documents(@Query('status') status?: string) {
    return this.store.listDocuments(status);
  }

  @Post('documents/:id/requeue')
  @HttpCode(200)
  @ApiOperation({ summary: 'Recoloca na fila um documento em dead-letter (FAILED)' })
  async requeue(@Param('id') id: string) {
    if (!(await this.store.requeue(id))) throw new NotFoundError(`Documento ${id} não está em FAILED/RETRY`);
    return { documentId: id, status: 'PENDING' };
  }

  @Get('proposals')
  @ApiQuery({ name: 'status', required: false, enum: ['PENDING_REVIEW', 'APPROVED', 'REJECTED'] })
  @ApiQuery({ name: 'contractId', required: false })
  proposals(@Query('status') status?: string, @Query('contractId') contractId?: string) {
    return this.store.listProposals({ status, contractId });
  }

  @Post('proposals/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Aprovação humana: materializa o fato e reaudita o contrato' })
  approve(@Param('id') id: string, @Body() dto: ApproveProposalDto) {
    return this.review.approve({ proposalId: id, ...dto });
  }

  @Post('proposals/:id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rejeição humana com motivo estruturado' })
  reject(@Param('id') id: string, @Body() dto: RejectProposalDto) {
    return this.review.reject({ proposalId: id, ...dto });
  }

  @Get('usage')
  @ApiOperation({ summary: 'Telemetria de uso da IA (chamadas, tokens, cache hits, falhas) — base FinOps' })
  usage() {
    return this.store.usage();
  }
}
