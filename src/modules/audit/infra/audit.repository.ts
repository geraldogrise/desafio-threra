import { Injectable } from '@nestjs/common';
import { DatabaseService, Queryable } from '../../../infra/database/database.service';
import { IsoDate } from '../../../shared/domain/iso-date';
import { Finding, InvoiceLine, Measurement, MovementType } from '../domain/audit.types';
import { CategoryPolicyConfig } from '../domain/categories/category-policy.registry';

interface InvoiceLineRow {
  line_key: string;
  miro_doc: string;
  contract_id: string;
  boletim_id: string | null;
  movement_type: MovementType;
  issue_date: IsoDate;
  quantity: string;
  unit_price: string;
  total_abs: string;
  signed_total: string;
  signed_quantity: string;
  ordinal: number;
}

interface MeasurementRow {
  boletim_id: string;
  contract_id: string;
  item_code: string;
  service_date: IsoDate;
  approval_date: IsoDate | null;
  quantity: string;
  sla_pct: string;
}

interface CategoryPolicyRow {
  category_code: string;
  policy_key: CategoryPolicyConfig['policyKey'];
  params: CategoryPolicyConfig['params'];
}

@Injectable()
export class AuditRepository {
  constructor(private readonly db: DatabaseService) {}

  async invoiceLines(q: Queryable, contractId: string): Promise<InvoiceLine[]> {
    const res = await q.query<InvoiceLineRow>(`SELECT * FROM auditoria.invoice_lines WHERE contract_id = $1`, [
      contractId,
    ]);
    return res.rows.map((r) => ({
      lineKey: r.line_key,
      miroDoc: r.miro_doc,
      contractId: r.contract_id,
      boletimId: r.boletim_id,
      movementType: r.movement_type,
      issueDate: r.issue_date,
      quantity: r.quantity,
      unitPrice: r.unit_price,
      totalAbs: r.total_abs,
      signedTotal: r.signed_total,
      signedQuantity: r.signed_quantity,
      ordinal: r.ordinal,
    }));
  }

  async measurements(q: Queryable, boletimIds: string[]): Promise<Map<string, Measurement>> {
    if (boletimIds.length === 0) return new Map();
    const res = await q.query<MeasurementRow>(
      `SELECT * FROM auditoria.measurements WHERE boletim_id = ANY($1::text[])`,
      [boletimIds],
    );
    return new Map(
      res.rows.map((r) => [
        r.boletim_id,
        {
          boletimId: r.boletim_id,
          contractId: r.contract_id,
          itemCode: r.item_code,
          serviceDate: r.service_date,
          approvalDate: r.approval_date,
          quantity: r.quantity,
          slaPct: r.sla_pct,
        } satisfies Measurement,
      ]),
    );
  }

  async categoryConfig(q: Queryable, categoryCode: string): Promise<CategoryPolicyConfig | null> {
    const res = await q.query<CategoryPolicyRow>(
      `SELECT category_code, policy_key, params FROM auditoria.category_policies WHERE category_code = $1`,
      [categoryCode],
    );
    const r = res.rows[0];
    return r ? { categoryCode: r.category_code, policyKey: r.policy_key, params: r.params } : null;
  }

  async startRun(q: Queryable, contractId: string, rulesetVersion: string, triggeredBy: string): Promise<string> {
    const res = await q.query<{ run_id: string }>(
      `INSERT INTO auditoria.audit_runs (contract_id, ruleset_version, triggered_by) VALUES ($1,$2,$3) RETURNING run_id`,
      [contractId, rulesetVersion, triggeredBy],
    );
    return res.rows[0].run_id;
  }

  async finishRun(q: Queryable, runId: string, stats: unknown): Promise<void> {
    await q.query(`UPDATE auditoria.audit_runs SET finished_at = now(), stats = $2 WHERE run_id = $1`, [runId, stats]);
  }

  /** Upsert em lote dos achados; achados que deixaram de ocorrer são marcados como resolvidos. */
  async saveFindings(
    q: Queryable,
    contractId: string,
    runId: string,
    findings: Finding[],
  ): Promise<{ resolved: number }> {
    if (findings.length) {
      await q.query(
        `INSERT INTO auditoria.audit_findings
           (contract_id, subject_type, subject_key, rule_code, severity, message, calculation, financial_impact, status, first_run_id, last_run_id)
         SELECT $1, f.subject_type, f.subject_key, f.rule_code, f.severity, f.message, f.calculation, f.financial_impact, 'OPEN', $2, $2
           FROM jsonb_to_recordset($3::jsonb) AS f(subject_type text, subject_key text, rule_code text, severity text,
                                                   message text, calculation jsonb, financial_impact numeric)
         ON CONFLICT (subject_key, rule_code) DO UPDATE SET
           severity = EXCLUDED.severity, message = EXCLUDED.message, calculation = EXCLUDED.calculation,
           financial_impact = EXCLUDED.financial_impact, status = 'OPEN', last_run_id = EXCLUDED.last_run_id, updated_at = now()`,
        [
          contractId,
          runId,
          JSON.stringify(
            findings.map((f) => ({
              subject_type: f.subjectType,
              subject_key: f.subjectKey,
              rule_code: f.ruleCode,
              severity: f.severity,
              message: f.message,
              calculation: f.calculation,
              financial_impact: f.financialImpact,
            })),
          ),
        ],
      );
    }
    const resolved = await q.query(
      `UPDATE auditoria.audit_findings SET status = 'RESOLVED_BY_REAUDIT', updated_at = now()
        WHERE contract_id = $1 AND status = 'OPEN' AND last_run_id <> $2`,
      [contractId, runId],
    );
    return { resolved: resolved.rowCount ?? 0 };
  }

  async listFindings(filter: {
    contractId?: string;
    severity?: string;
    status?: string;
    ruleCode?: string;
    limit: number;
    offset: number;
  }) {
    const res = await this.db.query(
      `SELECT finding_id, contract_id, subject_type, subject_key, rule_code, severity, message, calculation,
              financial_impact, status, first_run_id, last_run_id, created_at, updated_at
         FROM auditoria.audit_findings
        WHERE ($1::text IS NULL OR contract_id = $1) AND ($2::text IS NULL OR severity = $2)
          AND ($3::text IS NULL OR status = $3) AND ($4::text IS NULL OR rule_code = $4)
        ORDER BY CASE severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, contract_id, finding_id
        LIMIT $5 OFFSET $6`,
      [
        filter.contractId ?? null,
        filter.severity ?? null,
        filter.status ?? null,
        filter.ruleCode ?? null,
        filter.limit,
        filter.offset,
      ],
    );
    return res.rows;
  }
}
