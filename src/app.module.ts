import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { DatabaseModule } from './infra/database/database.module';
import { AiExtractionModule } from './modules/ai-extraction/ai-extraction.module';
import { AuditModule } from './modules/audit/audit.module';
import { ContractsModule } from './modules/contracts/contracts.module';
import { IngestionModule } from './modules/ingestion/ingestion.module';
import { LedgerModule } from './modules/ledger/ledger.module';

@Module({
  imports: [DatabaseModule, LedgerModule, ContractsModule, AuditModule, IngestionModule, AiExtractionModule],
  controllers: [HealthController],
})
export class AppModule {}
