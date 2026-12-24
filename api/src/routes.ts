import {
  app,
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext,
} from "@azure/functions";
import {
  absenceInputSchema,
  clientInputSchema,
  decisionSchema,
  employeeInputSchema,
  hasPermission,
  timeEventInputSchema,
} from "@crm-rspnds/shared";
import {
  BlobServiceClient,
  generateBlobSASQueryParameters,
  BlobSASPermissions,
} from "@azure/storage-blob";
import { DefaultAzureCredential } from "@azure/identity";
import { randomUUID } from "node:crypto";
import { getPool } from "./db.js";
import { createHandler, jsonResponse, RequestValidationError } from "./http/responses.js";
import { createClientRepository } from "./repositories/clients.js";
import { checkPayrollReadiness } from "./services/payroll-readiness.js";
import { renderPayslipPreparationPdf } from "./services/payslip-pdf.js";
import type { AuthenticatedUser } from "./auth/authenticate.js";

function requirePermission(
  user: AuthenticatedUser,
  permission: Parameters<typeof hasPermission>[1],
) {
  return hasPermission(user.roles, permission);
}

async function getEmployeeId(oid: string): Promise<string | undefined> {
  const result = await getPool().query<{ id: string }>(
    "SELECT id FROM employee WHERE entra_oid = $1",
    [oid],
  );
  return result.rows[0]?.id;
}

async function readJson(request: HttpRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new RequestValidationError("Le corps de la requête doit être un objet JSON valide.");
  }
}

function validationError(error: { issues: readonly { path: PropertyKey[]; message: string }[] }) {
  return {
    error: {
      code: "VALIDATION_ERROR",
      message: "Les données envoyées ne sont pas valides.",
      details: error.issues.map((issue) => ({
        field: issue.path.map(String).join("."),
        message: issue.message,
      })),
    },
  };
}

function register(
  route: string,
  methods: ("GET" | "POST" | "PATCH" | "OPTIONS")[],
  callback: (
    request: HttpRequest,
    user: AuthenticatedUser,
    context: InvocationContext,
  ) => Promise<HttpResponseInit>,
) {
  app.http(route.replaceAll("/", "_"), {
    methods,
    authLevel: "anonymous",
    route,
    handler: createHandler(async (request, user, context) => {
      if (request.method === "OPTIONS") {
        return jsonResponse(204, {}, request);
      }
      return callback(request, user, context);
    }),
  });
}

app.http("health", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "api/v1/health",
  handler: async (request) => jsonResponse(200, { data: { status: "ok" } }, request),
});

register("api/v1/clients", ["GET", "POST"], async (request, user) => {
  if (request.method === "GET") {
    if (!requirePermission(user, "clients:read")) {
      return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
    }
    const search = request.query.get("search")?.slice(0, 100);
    const data = await createClientRepository(getPool()).list(search);
    return jsonResponse(200, { data }, request);
  }
  if (!requirePermission(user, "clients:write")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const parsed = clientInputSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return jsonResponse(400, validationError(parsed.error), request);
  }
  const client = await createClientRepository(getPool()).create(parsed.data);
  await getPool().query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id)
     SELECT id, $2, $3, $4 FROM user_account WHERE entra_oid = $1`,
    [user.oid, "CREATE", "client", String(client["id"])],
  );
  return jsonResponse(201, { data: client }, request);
});

register("api/v1/employees", ["GET", "POST"], async (request, user) => {
  if (request.method === "GET") {
    if (!requirePermission(user, "employees:read")) {
      return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
    }
    const isOrganizationReader = user.roles.some((role) =>
      ["Administrator", "RH", "Paie"].includes(role),
    );
    const employeeId = await getEmployeeId(user.oid);
    const result = await getPool().query(
      `SELECT id, display_name AS "displayName", work_email AS "workEmail",
         employment_start AS "employmentStart", employment_end AS "employmentEnd",
         contract_type AS "contractType", weekly_contract_minutes AS "weeklyContractMinutes",
         status
       FROM employee
       WHERE $1::boolean OR id = $2 OR manager_id = $2
       ORDER BY display_name LIMIT 200`,
      [isOrganizationReader, employeeId ?? null],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!requirePermission(user, "employees:write")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const parsed = employeeInputSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return jsonResponse(400, validationError(parsed.error), request);
  }
  const employee = parsed.data;
  const result = await getPool().query(
    `INSERT INTO employee
       (display_name, work_email, entra_oid, manager_id, employment_start, employment_end,
        contract_type, weekly_contract_minutes, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, display_name AS "displayName", work_email AS "workEmail", status`,
    [
      employee.displayName,
      employee.workEmail,
      employee.entraOid ?? null,
      employee.managerId ?? null,
      employee.employmentStart,
      employee.employmentEnd ?? null,
      employee.contractType,
      employee.weeklyContractMinutes,
      employee.status,
    ],
  );
  await getPool().query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id)
     SELECT id, $2, $3, $4 FROM user_account WHERE entra_oid = $1`,
    [user.oid, "CREATE", "employee", result.rows[0].id],
  );
  return jsonResponse(201, { data: result.rows[0] }, request);
});

register("api/v1/time-events", ["GET", "POST"], async (request, user) => {
  const employeeId = await getEmployeeId(user.oid);
  if (!employeeId) {
    return jsonResponse(
      403,
      {
        error: {
          code: "EMPLOYEE_NOT_LINKED",
          message: "Aucun profil collaborateur n’est associé.",
        },
      },
      request,
    );
  }
  if (request.method === "GET") {
    const employeeId = await getEmployeeId(user.oid);
    const organizationReader = user.roles.some((role) => ["Administrator", "RH"].includes(role));
    const teamReader = user.roles.includes("Manager");
    if (!employeeId && !organizationReader) {
      return jsonResponse(
        403,
        {
          error: {
            code: "EMPLOYEE_NOT_LINKED",
            message: "Aucun profil collaborateur n’est associé.",
          },
        },
        request,
      );
    }
    const result = await getPool().query(
      `SELECT t.id, t.employee_id AS "employeeId", t.event_type AS type,
         t.occurred_at AS "occurredAt", t.approval,
         ($3::boolean OR ($4::boolean AND e.manager_id = $2)) AS "canDecide"
       FROM time_event t
       JOIN employee e ON e.id = t.employee_id
       WHERE ($1::boolean AND (t.employee_id = $2 OR ($4::boolean AND e.manager_id = $2)))
         OR $3::boolean
       ORDER BY occurred_at DESC LIMIT 200`,
      [Boolean(employeeId), employeeId ?? null, organizationReader, teamReader],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!requirePermission(user, "time:write")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const parsed = timeEventInputSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return jsonResponse(400, validationError(parsed.error), request);
  }
  if (
    parsed.data.correctionReason === undefined &&
    Math.abs(Date.now() - Date.parse(parsed.data.occurredAt)) > 5 * 60_000
  ) {
    return jsonResponse(
      400,
      {
        error: {
          code: "CORRECTION_REASON_REQUIRED",
          message: "Une correction doit comporter un motif.",
        },
      },
      request,
    );
  }
  const result = await getPool().query(
    `INSERT INTO time_event (employee_id, event_type, occurred_at, correction_reason, created_by)
     SELECT $1, $2, $3, $4, id FROM user_account WHERE entra_oid = $5
     RETURNING id, event_type AS type, occurred_at AS "occurredAt", approval`,
    [
      employeeId,
      parsed.data.type,
      parsed.data.occurredAt,
      parsed.data.correctionReason ?? null,
      user.oid,
    ],
  );
  if (result.rowCount !== 1) {
    return jsonResponse(
      403,
      {
        error: {
          code: "USER_NOT_REGISTERED",
          message: "Le compte utilisateur n’est pas provisionné.",
        },
      },
      request,
    );
  }
  await getPool().query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, changes)
     SELECT id, 'CREATE', 'time_event', $2, $3 FROM user_account WHERE entra_oid = $1`,
    [
      user.oid,
      result.rows[0].id,
      JSON.stringify({
        type: parsed.data.type,
        occurredAt: parsed.data.occurredAt,
        corrected: parsed.data.correctionReason !== undefined,
      }),
    ],
  );
  return jsonResponse(201, { data: result.rows[0] }, request);
});

register("api/v1/time-events/{id}/decision", ["PATCH"], async (request, user) => {
  if (!requirePermission(user, "time:approve")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const parsed = decisionSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return jsonResponse(400, validationError(parsed.error), request);
  }
  const organizationReviewer = user.roles.some((role) => ["Administrator", "RH"].includes(role));
  const managerId = organizationReviewer ? null : await getEmployeeId(user.oid);
  if (!organizationReviewer && (!managerId || !user.roles.includes("Manager"))) {
    return jsonResponse(
      403,
      {
        error: { code: "FORBIDDEN", message: "Vous n’êtes pas autorisé à traiter ces pointages." },
      },
      request,
    );
  }
  const reviewer = await getPool().query<{ id: string }>(
    "SELECT id FROM user_account WHERE entra_oid = $1",
    [user.oid],
  );
  const result = await getPool().query(
    `UPDATE time_event t SET approval = $1
     WHERE t.id = $2 AND t.approval = 'PENDING'
       AND ($3::uuid IS NULL OR EXISTS (
         SELECT 1 FROM employee e WHERE e.id = t.employee_id AND e.manager_id = $3
       ))
     RETURNING t.id, t.employee_id AS "employeeId", t.event_type AS type,
       t.occurred_at AS "occurredAt", t.approval`,
    [parsed.data.decision, request.params["id"], managerId ?? null],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      {
        error: {
          code: "NOT_FOUND",
          message: "Pointage introuvable, hors périmètre ou déjà traité.",
        },
      },
      request,
    );
  }
  if (reviewer.rows[0]) {
    await getPool().query(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, changes)
       VALUES ($1, 'DECIDE', 'time_event', $2, $3)`,
      [reviewer.rows[0].id, result.rows[0].id, JSON.stringify({ decision: parsed.data.decision })],
    );
  }
  return jsonResponse(200, { data: result.rows[0] }, request);
});

register("api/v1/absences", ["GET", "POST"], async (request, user) => {
  const employeeId = await getEmployeeId(user.oid);
  if (request.method === "GET") {
    const organizationReader = user.roles.some((role) => ["Administrator", "RH"].includes(role));
    const teamReader = user.roles.includes("Manager");
    if (!employeeId && !organizationReader) {
      return jsonResponse(
        403,
        {
          error: {
            code: "EMPLOYEE_NOT_LINKED",
            message: "Aucun profil collaborateur n’est associé.",
          },
        },
        request,
      );
    }
    const result = await getPool().query(
      `SELECT a.id, a.employee_id AS "employeeId",
         (e.manager_id = $2 AND $4::boolean OR $3::boolean) AS "canDecide",
         a.absence_type_id AS "absenceTypeId", a.starts_at AS "startsAt",
         a.ends_at AS "endsAt", a.reason, a.state, a.created_at AS "createdAt"
       FROM absence_request a JOIN employee e ON e.id = a.employee_id
       WHERE ($1::boolean AND (a.employee_id = $2 OR ($4::boolean AND e.manager_id = $2)))
         OR $3::boolean
       ORDER BY starts_at DESC LIMIT 200`,
      [Boolean(employeeId), employeeId ?? null, organizationReader, teamReader],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!employeeId) {
    return jsonResponse(
      403,
      {
        error: {
          code: "EMPLOYEE_NOT_LINKED",
          message: "Aucun profil collaborateur n’est associé.",
        },
      },
      request,
    );
  }
  if (!requirePermission(user, "absence:write")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const parsed = absenceInputSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return jsonResponse(400, validationError(parsed.error), request);
  }
  const result = await getPool().query(
    `INSERT INTO absence_request (employee_id, absence_type_id, starts_at, ends_at, reason, created_by)
     SELECT $1, $2, $3, $4, $5, user_account.id
     FROM user_account WHERE user_account.entra_oid = $6
     RETURNING id, absence_type_id AS "absenceTypeId", starts_at AS "startsAt",
       ends_at AS "endsAt", reason, state`,
    [
      employeeId,
      parsed.data.absenceTypeId,
      parsed.data.startsAt,
      parsed.data.endsAt,
      parsed.data.reason ?? null,
      user.oid,
    ],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      403,
      { error: { code: "USER_NOT_REGISTERED", message: "Compte utilisateur non provisionné." } },
      request,
    );
  }
  const manager = await getPool().query<{ work_email: string }>(
    `SELECT manager.work_email
     FROM employee employee
     JOIN employee manager ON manager.id = employee.manager_id
     WHERE employee.id = $1`,
    [employeeId],
  );
  if (manager.rows[0]?.work_email) {
    await getPool().query(
      `INSERT INTO notification_outbox (recipient, subject, body_text)
       VALUES ($1, $2, $3)`,
      [
        manager.rows[0].work_email,
        "Nouvelle demande d’absence",
        "Une nouvelle demande d’absence attend votre validation dans l’espace collaborateur.",
      ],
    );
  }
  await getPool().query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id)
     SELECT id, 'CREATE', 'absence_request', $2 FROM user_account WHERE entra_oid = $1`,
    [user.oid, result.rows[0].id],
  );
  return jsonResponse(201, { data: result.rows[0] }, request);
});

register("api/v1/absences/{id}/decision", ["PATCH"], async (request, user) => {
  if (!requirePermission(user, "absence:approve")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const parsed = decisionSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return jsonResponse(400, validationError(parsed.error), request);
  }
  const reviewer = await getPool().query<{ id: string }>(
    `SELECT id FROM user_account WHERE entra_oid = $1`,
    [user.oid],
  );
  if (!reviewer.rows[0]) {
    return jsonResponse(
      403,
      { error: { code: "USER_NOT_REGISTERED", message: "Compte non provisionné." } },
      request,
    );
  }
  const organizationReviewer = user.roles.some((role) => ["Administrator", "RH"].includes(role));
  const managerId = organizationReviewer ? null : await getEmployeeId(user.oid);
  if (!organizationReviewer && (!managerId || !user.roles.includes("Manager"))) {
    return jsonResponse(
      403,
      { error: { code: "FORBIDDEN", message: "Vous n’êtes pas autorisé à traiter ces demandes." } },
      request,
    );
  }
  const result = await getPool().query<{
    id: string;
    state: string;
    decided_at: Date;
    employee_id: string;
  }>(
    `UPDATE absence_request a
     SET state = $1, decided_by = $2, decided_at = now(), decision_reason = $3
     WHERE a.id = $4 AND a.state = 'PENDING'
       AND ($5::uuid IS NULL OR EXISTS (
         SELECT 1 FROM employee e WHERE e.id = a.employee_id AND e.manager_id = $5
       ))
     RETURNING a.id, a.state, a.decided_at, a.employee_id`,
    [
      parsed.data.decision,
      reviewer.rows[0].id,
      parsed.data.reason ?? null,
      request.params["id"],
      managerId,
    ],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      { error: { code: "NOT_FOUND", message: "Demande non trouvée ou déjà traitée." } },
      request,
    );
  }
  const employee = await getPool().query<{ work_email: string }>(
    "SELECT work_email FROM employee WHERE id = $1",
    [result.rows[0].employee_id],
  );
  if (employee.rows[0]) {
    await getPool().query(
      `INSERT INTO notification_outbox (recipient, subject, body_text)
       VALUES ($1, $2, $3)`,
      [
        employee.rows[0].work_email,
        "Mise à jour de votre demande d’absence",
        `Votre demande d’absence a été ${parsed.data.decision === "APPROVED" ? "approuvée" : "refusée"}. Consultez votre espace collaborateur pour les détails.`,
      ],
    );
  }
  await getPool().query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, changes)
     VALUES ($1, 'DECIDE', 'absence_request', $2, $3)`,
    [reviewer.rows[0].id, result.rows[0].id, JSON.stringify({ decision: parsed.data.decision })],
  );
  return jsonResponse(
    200,
    {
      data: {
        id: result.rows[0].id,
        state: result.rows[0].state,
        decidedAt: result.rows[0].decided_at,
      },
    },
    request,
  );
});

register("api/v1/payroll/periods/{period}/readiness", ["GET"], async (request, user) => {
  if (!requirePermission(user, "payroll:read")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const period = request.params["period"];
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_PERIOD", message: "Période attendue : AAAA-MM." } },
      request,
    );
  }
  return jsonResponse(200, { data: await checkPayrollReadiness(getPool(), period) }, request);
});

register("api/v1/payroll/periods/{period}/payslips", ["POST"], async (request, user) => {
  if (!requirePermission(user, "payroll:issue")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const period = request.params["period"];
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_PERIOD", message: "Période attendue : AAAA-MM." } },
      request,
    );
  }
  const readiness = await checkPayrollReadiness(getPool(), period);
  if (!readiness.ready) {
    return jsonResponse(
      409,
      {
        error: {
          code: "PAYROLL_BLOCKED",
          message: "Émission bloquée.",
          anomalies: readiness.anomalies,
        },
      },
      request,
    );
  }

  const pool = getPool();
  const client = await pool.connect();
  const issued: { employeeId: string; payslipId: string }[] = [];
  try {
    await client.query("BEGIN");
    const periodResult = await client.query<{ id: string; state: string }>(
      "SELECT id, state FROM payroll_period WHERE period = $1 FOR UPDATE",
      [period],
    );
    const payrollPeriodId = periodResult.rows[0]?.id;
    if (!payrollPeriodId) {
      throw new RequestValidationError("La période de paie n’est pas initialisée.");
    }
    if (periodResult.rows[0]?.state === "ISSUED") {
      await client.query("ROLLBACK");
      return jsonResponse(
        409,
        {
          error: {
            code: "PERIOD_ALREADY_ISSUED",
            message: "La période a déjà été émise et ne peut pas être réémise.",
          },
        },
        request,
      );
    }
    const run = await client.query<{ id: string }>(
      `INSERT INTO payroll_run (payroll_period_id, rule_set_id, state, created_by)
       SELECT $1, $2, 'READY', id FROM user_account WHERE entra_oid = $3 RETURNING id`,
      [payrollPeriodId, readiness.ruleSetId, user.oid],
    );
    if (!run.rows[0]) {
      throw new RequestValidationError("Le compte Paie n’est pas provisionné.");
    }
    const payrollRunId = run.rows[0].id;
    const employees = await client.query<{
      employee_id: string;
      display_name: string;
      approved_minutes: number;
      absence_minutes: number;
    }>(
      `SELECT item.employee_id, e.display_name, item.approved_minutes, item.absence_minutes
       FROM payroll_employee_item item JOIN employee e ON e.id = item.employee_id
       WHERE item.payroll_period_id = $1 AND item.state = 'APPROVED'`,
      [payrollPeriodId],
    );
    const accountUrl = process.env["AZURE_STORAGE_ACCOUNT_URL"];
    const containerName = process.env["AZURE_STORAGE_CONTAINER"] ?? "";
    if (!accountUrl || !process.env["AZURE_STORAGE_ACCOUNT_NAME"] || !containerName) {
      throw new Error("Le stockage Azure Blob n’est pas configuré.");
    }
    const blobService = new BlobServiceClient(accountUrl, new DefaultAzureCredential());
    const container = blobService.getContainerClient(containerName);
    for (const employee of employees.rows) {
      const payslipId = randomUUID();
      const number = `PREP-${period}-${payslipId.slice(0, 8).toUpperCase()}`;
      const variableResult = await client.query<{
        kind: string;
        amount_minor: number;
        currency: string;
        description: string;
      }>(
        `SELECT kind, amount_minor, currency, description
         FROM payroll_variable v JOIN payroll_employee_item i ON i.id = v.payroll_employee_item_id
         WHERE i.payroll_period_id = $1 AND i.employee_id = $2 AND v.state = 'APPROVED'`,
        [payrollPeriodId, employee.employee_id],
      );
      const pdf = await renderPayslipPreparationPdf({
        number,
        period,
        employeeName: employee.display_name,
        approvedMinutes: employee.approved_minutes,
        absenceMinutes: employee.absence_minutes,
        variables: variableResult.rows.map((variable) => ({
          kind: variable.kind,
          amountMinor: Number(variable.amount_minor),
          currency: variable.currency,
          description: variable.description,
        })),
      });
      const blobName = `payslips/${period}/${employee.employee_id}/${payslipId}.pdf`;
      await container.getBlockBlobClient(blobName).uploadData(pdf, {
        blobHTTPHeaders: { blobContentType: "application/pdf" },
      });
      await client.query(
        `INSERT INTO payslip (id, payroll_run_id, employee_id, number, blob_name)
         VALUES ($1, $2, $3, $4, $5)`,
        [payslipId, payrollRunId, employee.employee_id, number, blobName],
      );
      issued.push({ employeeId: employee.employee_id, payslipId });
    }
    await client.query(
      "UPDATE payroll_period SET state = 'ISSUED' WHERE id = $1 AND state <> 'ISSUED'",
      [payrollPeriodId],
    );
    await client.query(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, changes)
       SELECT id, 'ISSUE_PREPARATION', 'payroll_period', $2, $3
       FROM user_account WHERE entra_oid = $1`,
      [user.oid, payrollPeriodId, JSON.stringify({ period, count: issued.length })],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return jsonResponse(201, { data: { period, issued } }, request);
});

register("api/v1/payslips/{id}/download", ["GET"], async (request, user) => {
  const employeeId = await getEmployeeId(user.oid);
  const payrollReader = user.roles.some((role) => ["Paie", "Administrator"].includes(role));
  if (!payrollReader && !employeeId) {
    return jsonResponse(
      403,
      { error: { code: "FORBIDDEN", message: "Accès au bulletin refusé." } },
      request,
    );
  }
  const result = await getPool().query<{ blob_name: string }>(
    "SELECT blob_name FROM payslip WHERE id = $1 AND ($2::boolean OR employee_id = $3)",
    [request.params["id"], payrollReader, employeeId ?? null],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      { error: { code: "NOT_FOUND", message: "Bulletin non trouvé." } },
      request,
    );
  }
  const accountUrl = process.env["AZURE_STORAGE_ACCOUNT_URL"];
  const accountName = process.env["AZURE_STORAGE_ACCOUNT_NAME"];
  const containerName = process.env["AZURE_STORAGE_CONTAINER"];
  if (!accountUrl || !accountName || !containerName) {
    throw new Error("Le stockage Azure Blob n’est pas configuré.");
  }
  const blobService = new BlobServiceClient(accountUrl, new DefaultAzureCredential());
  const container = blobService.getContainerClient(containerName);
  const blob = container.getBlobClient(result.rows[0].blob_name);
  const key = await blobService.getUserDelegationKey(
    new Date(Date.now() - 60_000),
    new Date(Date.now() + 5 * 60_000),
  );
  const sas = generateBlobSASQueryParameters(
    {
      containerName,
      blobName: result.rows[0].blob_name,
      permissions: BlobSASPermissions.parse("r"),
      startsOn: new Date(Date.now() - 60_000),
      expiresOn: new Date(Date.now() + 5 * 60_000),
    },
    key,
    accountName,
  ).toString();
  return jsonResponse(200, { data: { url: `${blob.url}?${sas}`, expiresInSeconds: 300 } }, request);
});

register("api/v1/payslips", ["GET"], async (request, user) => {
  if (!requirePermission(user, "payslips:read") && !requirePermission(user, "payroll:read")) {
    return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
  }
  const isPayrollReader = user.roles.some((role) => ["Paie", "Administrator"].includes(role));
  const employeeId = await getEmployeeId(user.oid);
  if (!isPayrollReader && !employeeId) {
    return jsonResponse(
      403,
      {
        error: {
          code: "EMPLOYEE_NOT_LINKED",
          message: "Aucun profil collaborateur n’est associé.",
        },
      },
      request,
    );
  }
  const result = await getPool().query(
    `SELECT p.id, p.number, p.issued_at AS "issuedAt", e.id AS "employeeId",
       e.display_name AS "employeeName", period.period
     FROM payslip p
     JOIN employee e ON e.id = p.employee_id
     JOIN payroll_run run ON run.id = p.payroll_run_id
     JOIN payroll_period period ON period.id = run.payroll_period_id
     WHERE $1::boolean OR e.id = $2
     ORDER BY p.issued_at DESC LIMIT 100`,
    [isPayrollReader, employeeId ?? null],
  );
  return jsonResponse(200, { data: result.rows }, request);
});
