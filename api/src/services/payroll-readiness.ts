import type pg from "pg";
import { getPayrollReadiness } from "@crm-rspnds/shared";

interface PayrollRuleRow {
  id: string;
  name: string;
  source: string;
  effective_from: string;
  approved_at: Date | null;
}

interface PayrollEntryRow {
  employee_id: string;
  approved_minutes: number;
  absence_minutes: number;
  state: string;
  has_compensation: boolean;
  has_pending_variables: boolean;
}

export async function checkPayrollReadiness(pool: pg.Pool, period: string) {
  const [rulesResult, employeesResult] = await Promise.all([
    pool.query<PayrollRuleRow>(
      `SELECT rs.id, rs.name, rs.source, rs.effective_from, approval.approved_at
       FROM payroll_rule_set rs
       LEFT JOIN LATERAL (
         SELECT approved_at FROM payroll_rule_approval
         WHERE rule_set_id = rs.id ORDER BY approved_at DESC LIMIT 1
       ) approval ON true
       WHERE rs.effective_from <= ($1 || '-01')::date
          AND (rs.effective_until IS NULL OR rs.effective_until >=
            (($1 || '-01')::date + interval '1 month' - interval '1 day'))`,
      [period],
    ),
    pool.query<PayrollEntryRow>(
      `SELECT e.id AS employee_id, item.approved_minutes, item.absence_minutes, item.state,
         EXISTS (
           SELECT 1 FROM employee_compensation c
           WHERE c.employee_id = e.id AND c.valid_from <= ($1 || '-01')::date
             AND (c.valid_until IS NULL OR c.valid_until >=
               (($1 || '-01')::date + interval '1 month' - interval '1 day'))
         ) AS has_compensation,
         EXISTS (
           SELECT 1 FROM payroll_variable v
           JOIN payroll_employee_item item2 ON item2.id = v.payroll_employee_item_id
           JOIN payroll_period p2 ON p2.id = item2.payroll_period_id
           WHERE item2.employee_id = e.id AND p2.period = $1 AND v.state = 'PENDING'
         ) AS has_pending_variables
       FROM employee e
       LEFT JOIN payroll_period p ON p.period = $1
       LEFT JOIN payroll_employee_item item
         ON item.payroll_period_id = p.id AND item.employee_id = e.id
       WHERE e.status = 'ACTIVE'`,
      [period],
    ),
  ]);

  const requiredFields: Record<string, string | number | boolean | null> = {};
  for (const employee of employeesResult.rows) {
    requiredFields[`${employee.employee_id}.payrollItem`] =
      employee.state === "APPROVED" ? employee.employee_id : null;
    requiredFields[`${employee.employee_id}.compensation`] = employee.has_compensation
      ? employee.employee_id
      : null;
    requiredFields[`${employee.employee_id}.approvedHours`] =
      employee.state === "APPROVED" ? employee.approved_minutes : null;
    requiredFields[`${employee.employee_id}.absenceMinutes`] =
      employee.state === "APPROVED" ? employee.absence_minutes : null;
    requiredFields[`${employee.employee_id}.noPendingVariables`] = !employee.has_pending_variables;
  }

  const anomalies =
    employeesResult.rows.length === 0
      ? ["Aucun collaborateur actif n’est présent dans cette période."]
      : [];
  const readiness = getPayrollReadiness({
    requiredFields,
    rules: rulesResult.rows.map((rule) => ({
      name: rule.name,
      source: rule.source,
      effectiveFrom: rule.effective_from,
      approvedAt: rule.approved_at?.toISOString() ?? null,
    })),
  });
  return {
    ...readiness,
    anomalies: [...readiness.anomalies, ...anomalies],
    ready: readiness.ready && anomalies.length === 0,
    ruleSetId: rulesResult.rows.length === 1 ? rulesResult.rows[0]?.id : undefined,
  };
}
