import { Module } from '@nestjs/common';
import { ContractsModule } from '../contracts/contracts.module';
import { LedgerModule } from '../ledger/ledger.module';
import { AuditController } from './api/audit.controller';
import { AUDIT_ENGINE, AuditService } from './application/audit.service';
import { AuditEngine } from './domain/audit-engine';
import { BandedSlaPolicy } from './domain/categories/banded-sla.policy';
import { CATEGORY_POLICIES, CategoryPolicy } from './domain/categories/category-policy';
import { CategoryPolicyRegistry } from './domain/categories/category-policy.registry';
import { LinearSlaPolicy } from './domain/categories/linear-sla.policy';
import { LocacaoPolicy } from './domain/categories/locacao.policy';
import { AuditRepository } from './infra/audit.repository';

/**
 * Para adicionar uma nova FAMÍLIA de regras: crie a classe CategoryPolicy e inclua-a em
 * CATEGORY_POLICIES. Para uma nova CATEGORIA de família existente: apenas uma linha em
 * auditoria.category_policies (sem deploy).
 */
@Module({
  imports: [ContractsModule, LedgerModule],
  controllers: [AuditController],
  providers: [
    AuditRepository,
    AuditService,
    { provide: AUDIT_ENGINE, useFactory: () => new AuditEngine() },
    {
      provide: CATEGORY_POLICIES,
      useFactory: (): CategoryPolicy[] => [new LinearSlaPolicy(), new BandedSlaPolicy(), new LocacaoPolicy()],
    },
    {
      provide: CategoryPolicyRegistry,
      inject: [CATEGORY_POLICIES],
      useFactory: (p: CategoryPolicy[]) => new CategoryPolicyRegistry(p),
    },
  ],
  exports: [AuditService],
})
export class AuditModule {}
