import { Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsoDate } from '../../../shared/domain/iso-date';
import { IsoDatePipe, parseAsOf } from '../../../shared/http/iso-date.pipe';
import { LedgerService } from '../../ledger/ledger.service';
import { ContractsService } from '../application/contracts.service';

@ApiTags('contracts')
@Controller('contracts')
export class ContractsController {
  constructor(
    private readonly contracts: ContractsService,
    private readonly ledger: LedgerService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Lista contratos consolidados com contagem de achados críticos e propostas pendentes' })
  @ApiQuery({ name: 'category', required: false, example: 'LIMPEZA' })
  @ApiQuery({ name: 'regional', required: false, example: 'SUL' })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 50 })
  @ApiQuery({ name: 'offset', required: false, type: Number, example: 0 })
  list(
    @Query('category') category?: string,
    @Query('regional') regional?: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit = 50,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset = 0,
  ) {
    return this.contracts.list({ category, regional, limit: Math.min(limit, 500), offset });
  }

  @Get(':id/state')
  @ApiOperation({
    summary: 'Estado vigente do contrato na data de competência (vigência, suspensão, corte, teto e preços LPU)',
  })
  @ApiQuery({ name: 'date', example: '2024-04-05' })
  @ApiQuery({ name: 'asOf', required: false, description: 'Instante de conhecimento (bitemporal), ISO-8601' })
  state(@Param('id') id: string, @Query('date', new IsoDatePipe()) date: IsoDate, @Query('asOf') asOf?: string) {
    return this.contracts.stateAt(id, date, parseAsOf(asOf));
  }

  @Get(':id/timeline')
  @ApiOperation({ summary: 'Linha do tempo jurídica consolidada (períodos, eventos com proveniência, LPU efetiva)' })
  @ApiQuery({ name: 'asOf', required: false })
  timeline(@Param('id') id: string, @Query('asOf') asOf?: string) {
    return this.contracts.timeline(id, parseAsOf(asOf));
  }

  @Get(':id/balance')
  @ApiOperation({ summary: 'Saldo (projeção) + verificação de consistência contra o razão' })
  balance(@Param('id') id: string) {
    return this.ledger.balance(id);
  }

  @Get(':id/ledger')
  @ApiOperation({ summary: 'Lançamentos do razão de saldo do contrato' })
  entries(@Param('id') id: string) {
    return this.ledger.entries(id);
  }
}
