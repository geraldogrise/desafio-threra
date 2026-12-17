import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { ContractsController } from './api/contracts.controller';
import { ContractsService } from './application/contracts.service';
import { ContractsRepository } from './infra/contracts.repository';

@Module({
  imports: [LedgerModule],
  controllers: [ContractsController],
  providers: [ContractsRepository, ContractsService],
  exports: [ContractsRepository, ContractsService],
})
export class ContractsModule {}
