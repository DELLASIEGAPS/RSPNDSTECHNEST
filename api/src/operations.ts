import {
  app,
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext,
} from "@azure/functions";
import {
  absenceTypeInputSchema,
  clientAddressInputSchema,
  clientContactInputSchema,
  clientContractInputSchema,
  compensationInputSchema,
  hasPermission,
  missionInputSchema,
  missionAssignmentInputSchema,
  missionRateInputSchema,
  payrollRuleSetInputSchema,
  payrollVariableSchema,
  roles,
  calculateTimesheetTotals,
  calculateWorkedMinutes,
  timesheetPeriodInputSchema,
} from "@crm-rspnds/shared";
import { getPool } from "./db.js";
import { createHandler, jsonResponse, RequestValidationError } from "./http/responses.js";
import type { AuthenticatedUser } from "./auth/authenticate.js";

function registerOperation(
  route: string,
  methods: ("GET" | "POST" | "PATCH")[],
  callback: (
    request: HttpRequest,
    user: AuthenticatedUser,
    context: InvocationContext,
  ) => Promise<HttpResponseInit>,
) {
  app.http(`operation_${route.replaceAll("/", "_").replaceAll("{", "").replaceAll("}", "")}`, {
    methods,
    authLevel: "anonymous",
    route,
    handler: createHandler(callback),
  });
}

function forbidden(request: HttpRequest) {
  return jsonResponse(403, { error: { code: "FORBIDDEN", message: "Accès refusé." } }, request);
}

registerOperation("api/v1/me", ["GET"], async (_request, user) =>
  jsonResponse(200, { data: { displayName: user.name, roles: user.roles } }, _request),
);

async function parseBody(request: HttpRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new RequestValidationError("Le corps de la requête doit être un objet JSON valide.");
  }
}

async function getAccountId(oid: string): Promise<string | undefined> {
  const result = await getPool().query<{ id: string }>(
    "SELECT id FROM user_account WHERE entra_oid = $1",
    [oid],
  );
  return result.rows[0]?.id;
}

async function addAudit(
  user: AuthenticatedUser,
  action: string,
  entityType: string,
  entityId: string,
  changes: Record<string, unknown> = {},
) {
  await getPool().query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, changes)
     SELECT id, $2, $3, $4, $5 FROM user_account WHERE entra_oid = $1`,
    [user.oid, action, entityType, entityId, JSON.stringify(changes)],
  );
}

registerOperation("api/v1/dashboard", ["GET"], async (request, user) => {
  if (!hasPermission(user.roles, "dashboard:read")) return forbidden(request);
  const period = new Date().toISOString().slice(0, 7);
  const [clients, employees, present, absences, payroll] = await Promise.all([
    getPool().query<{ count: string }>("SELECT count(*) FROM client WHERE status = 'ACTIVE'"),
    getPool().query<{ count: string }>("SELECT count(*) FROM employee WHERE status = 'ACTIVE'"),
    getPool().query<{ count: string }>(
      `SELECT count(*) FROM (
         SELECT DISTINCT ON (employee_id) employee_id, event_type
         FROM time_event
         WHERE occurred_at >= date_trunc('day', now()) AND approval = 'APPROVED'
         ORDER BY employee_id, occurred_at DESC
       ) latest WHERE event_type <> 'DEPARTURE'`,
    ),
    getPool().query<{ count: string }>(
      "SELECT count(*) FROM absence_request WHERE state = 'PENDING'",
    ),
    getPool().query<{ count: string }>(
      `SELECT count(*) FROM employee e
       LEFT JOIN payroll_period p ON p.period = $1
       LEFT JOIN payroll_employee_item i ON i.payroll_period_id = p.id AND i.employee_id = e.id
       WHERE e.status = 'ACTIVE' AND COALESCE(i.state, 'PENDING') <> 'APPROVED'`,
      [period],
    ),
  ]);
  const canSeeAll = user.roles.some((role) => ["Administrator", "RH", "Paie"].includes(role));
  const employeeId = await getPool().query<{ id: string }>(
    "SELECT id FROM employee WHERE entra_oid = $1",
    [user.oid],
  );
  const monthEvents = await getPool().query<{
    employee_id: string;
    event_type: string;
    occurred_at: Date;
  }>(
    `SELECT employee_id, event_type, occurred_at FROM time_event
     WHERE approval = 'APPROVED' AND occurred_at >= date_trunc('month', now())
       AND ($1::boolean OR employee_id = $2)
     ORDER BY employee_id, occurred_at`,
    [canSeeAll, employeeId.rows[0]?.id ?? null],
  );
  const byDay = new Map<string, { type: string; occurredAt: string }[]>();
  for (const event of monthEvents.rows) {
    const key = `${event.employee_id}:${event.occurred_at.toISOString().slice(0, 10)}`;
    const events = byDay.get(key) ?? [];
    events.push({ type: event.event_type, occurredAt: event.occurred_at.toISOString() });
    byDay.set(key, events);
  }
  let monthMinutes = 0;
  for (const events of byDay.values()) {
    const sorted = [...events].sort(
      (left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt),
    );
    let start: number | undefined;
    let breakStart: number | undefined;
    let breakMinutes = 0;
    for (const event of sorted) {
      const time = Date.parse(event.occurredAt);
      if (event.type === "ARRIVAL") start = time;
      if (event.type === "BREAK_START") breakStart = time;
      if (event.type === "BREAK_END" && breakStart !== undefined) {
        breakMinutes += Math.max(0, (time - breakStart) / 60_000);
        breakStart = undefined;
      }
      if (event.type === "DEPARTURE" && start !== undefined) {
        monthMinutes += Math.max(0, (time - start) / 60_000 - breakMinutes);
        start = undefined;
        breakMinutes = 0;
      }
    }
  }
  return jsonResponse(
    200,
    {
      data: {
        activeClients: Number(clients.rows[0]?.count ?? 0),
        activeEmployees: Number(employees.rows[0]?.count ?? 0),
        presentEmployees: Number(present.rows[0]?.count ?? 0),
        monthMinutes: Math.round(monthMinutes),
        pendingAbsences: Number(absences.rows[0]?.count ?? 0),
        pendingPayslips: Number(payroll.rows[0]?.count ?? 0),
      },
    },
    request,
  );
});

registerOperation("api/v1/missions", ["GET", "POST"], async (request, user) => {
  if (!hasPermission(user.roles, request.method === "GET" ? "clients:read" : "clients:write")) {
    return forbidden(request);
  }
  if (request.method === "GET") {
    const result = await getPool().query(
      `SELECT m.id, m.title, c.name AS "clientName", m.starts_on AS "startsOn",
        m.ends_on AS "endsOn", m.status
       FROM mission m JOIN client c ON c.id = m.client_id
       ORDER BY m.starts_on DESC LIMIT 200`,
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  const parsed = missionInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Mission invalide.",
          details: parsed.error.issues,
        },
      },
      request,
    );
  }
  const mission = parsed.data;
  const result = await getPool().query(
    `INSERT INTO mission (client_id, title, starts_on, ends_on, status)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, title, client_id AS "clientId", starts_on AS "startsOn", ends_on AS "endsOn", status`,
    [mission.clientId, mission.title, mission.startsOn, mission.endsOn ?? null, mission.status],
  );
  await addAudit(user, "CREATE", "mission", result.rows[0].id);
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/clients/{id}", ["GET"], async (request, user) => {
  if (!hasPermission(user.roles, "clients:read")) return forbidden(request);
  const result = await getPool().query(
    `SELECT id, name, registration_number AS "registrationNumber", status,
       created_at AS "createdAt", updated_at AS "updatedAt"
     FROM client WHERE id = $1`,
    [request.params["id"]],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      { error: { code: "NOT_FOUND", message: "Client introuvable." } },
      request,
    );
  }
  const [contacts, addresses, contracts, interactions, missions] = await Promise.all([
    getPool().query(
      `SELECT id, display_name AS "displayName", email, phone, title
       FROM client_contact WHERE client_id = $1 ORDER BY display_name`,
      [result.rows[0].id],
    ),
    getPool().query(
      `SELECT id, label, street, postal_code AS "postalCode", city, country_code AS "countryCode"
       FROM client_address WHERE client_id = $1 ORDER BY label`,
      [result.rows[0].id],
    ),
    getPool().query(
      `SELECT id, reference, starts_on AS "startsOn", ends_on AS "endsOn", status
       FROM client_contract WHERE client_id = $1 ORDER BY starts_on DESC`,
      [result.rows[0].id],
    ),
    getPool().query(
      `SELECT id, interaction_type AS type, subject, external_reference AS "externalReference",
         occurred_at AS "occurredAt"
       FROM client_interaction WHERE client_id = $1 ORDER BY occurred_at DESC LIMIT 100`,
      [result.rows[0].id],
    ),
    getPool().query(
      `SELECT id, title, starts_on AS "startsOn", ends_on AS "endsOn", status
       FROM mission WHERE client_id = $1 ORDER BY starts_on DESC LIMIT 100`,
      [result.rows[0].id],
    ),
  ]);
  return jsonResponse(
    200,
    {
      data: {
        ...result.rows[0],
        contacts: contacts.rows,
        addresses: addresses.rows,
        contracts: contracts.rows,
        interactions: interactions.rows,
        missions: missions.rows,
      },
    },
    request,
  );
});

for (const related of [
  {
    kind: "contacts",
    tableName: "client_contact",
    schema: clientContactInputSchema,
    columns: "display_name, email, phone, title",
    select: 'id, display_name AS "displayName", email, phone, title',
    values: (value: Record<string, unknown>) => [
      value["displayName"],
      value["email"] ?? null,
      value["phone"] ?? null,
      value["title"] ?? null,
    ],
  },
  {
    kind: "addresses",
    tableName: "client_address",
    schema: clientAddressInputSchema,
    columns: "label, street, postal_code, city, country_code",
    select: 'id, label, street, postal_code AS "postalCode", city, country_code AS "countryCode"',
    values: (value: Record<string, unknown>) => [
      value["label"],
      value["street"],
      value["postalCode"],
      value["city"],
      value["countryCode"],
    ],
  },
] as const) {
  registerOperation(
    `api/v1/clients/{id}/${related.kind}`,
    ["GET", "POST"],
    async (request, user) => {
      if (!hasPermission(user.roles, request.method === "GET" ? "clients:read" : "clients:write")) {
        return forbidden(request);
      }
      const clientId = request.params["id"];
      if (request.method === "GET") {
        const result = await getPool().query(
          `SELECT ${related.select} FROM ${related.tableName} WHERE client_id = $1`,
          [clientId],
        );
        return jsonResponse(200, { data: result.rows }, request);
      }
      const parsed = related.schema.safeParse(await parseBody(request));
      if (!parsed.success) {
        return jsonResponse(
          400,
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Coordonnées client invalides.",
              details: parsed.error.issues,
            },
          },
          request,
        );
      }
      const value = parsed.data as Record<string, unknown>;
      const placeholders = related
        .values(value)
        .map((_, index) => `$${index + 2}`)
        .join(", ");
      const result = await getPool().query(
        `INSERT INTO ${related.tableName} (client_id, ${related.columns})
       VALUES ($1, ${placeholders}) RETURNING ${related.select}`,
        [clientId, ...related.values(value)],
      );
      if (!result.rows[0]) {
        return jsonResponse(
          404,
          { error: { code: "NOT_FOUND", message: "Client introuvable." } },
          request,
        );
      }
      await addAudit(user, "CREATE", related.tableName, result.rows[0].id);
      return jsonResponse(201, { data: result.rows[0] }, request);
    },
  );
}

registerOperation("api/v1/clients/{id}/contracts", ["GET", "POST"], async (request, user) => {
  if (!hasPermission(user.roles, request.method === "GET" ? "clients:read" : "clients:write")) {
    return forbidden(request);
  }
  const clientId = request.params["id"];
  if (request.method === "GET") {
    const result = await getPool().query(
      `SELECT id, reference, starts_on AS "startsOn", ends_on AS "endsOn", status
       FROM client_contract WHERE client_id = $1 ORDER BY starts_on DESC`,
      [clientId],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  const parsed = clientContractInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      { error: { code: "VALIDATION_ERROR", message: "Contrat client invalide." } },
      request,
    );
  }
  const result = await getPool().query(
    `INSERT INTO client_contract (client_id, reference, starts_on, ends_on, status)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, reference, starts_on AS "startsOn", ends_on AS "endsOn", status`,
    [
      clientId,
      parsed.data.reference,
      parsed.data.startsOn,
      parsed.data.endsOn ?? null,
      parsed.data.status,
    ],
  );
  await addAudit(user, "CREATE", "client_contract", result.rows[0].id);
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/missions/{id}/assignments", ["GET", "POST"], async (request, user) => {
  if (!hasPermission(user.roles, request.method === "GET" ? "clients:read" : "clients:write")) {
    return forbidden(request);
  }
  const missionId = request.params["id"];
  if (request.method === "GET") {
    const result = await getPool().query(
      `SELECT assignment.employee_id AS "employeeId", employee.display_name AS "displayName",
         assignment.starts_on AS "startsOn", assignment.ends_on AS "endsOn"
       FROM mission_assignment assignment JOIN employee ON employee.id = assignment.employee_id
       WHERE assignment.mission_id = $1 ORDER BY assignment.starts_on`,
      [missionId],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  const parsed = missionAssignmentInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      { error: { code: "VALIDATION_ERROR", message: "Affectation invalide." } },
      request,
    );
  }
  const result = await getPool().query(
    `INSERT INTO mission_assignment (mission_id, employee_id, starts_on, ends_on)
     VALUES ($1, $2, $3, $4)
     RETURNING mission_id AS "missionId", employee_id AS "employeeId",
       starts_on AS "startsOn", ends_on AS "endsOn"`,
    [missionId, parsed.data.employeeId, parsed.data.startsOn, parsed.data.endsOn ?? null],
  );
  await addAudit(user, "ASSIGN", "mission_assignment", `${missionId}:${parsed.data.employeeId}`);
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/missions/{id}/rates", ["GET", "POST"], async (request, user) => {
  if (!hasPermission(user.roles, request.method === "GET" ? "clients:read" : "clients:write")) {
    return forbidden(request);
  }
  const missionId = request.params["id"];
  if (request.method === "GET") {
    const result = await getPool().query(
      `SELECT id, rate_minor AS "rateMinor", currency, unit,
         valid_from AS "validFrom", valid_until AS "validUntil"
       FROM mission_rate WHERE mission_id = $1 ORDER BY valid_from DESC`,
      [missionId],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  const parsed = missionRateInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      { error: { code: "VALIDATION_ERROR", message: "Tarif de mission invalide." } },
      request,
    );
  }
  const result = await getPool().query(
    `INSERT INTO mission_rate (mission_id, rate_minor, currency, unit, valid_from, valid_until)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, rate_minor AS "rateMinor", currency, unit,
       valid_from AS "validFrom", valid_until AS "validUntil"`,
    [
      missionId,
      parsed.data.rateMinor,
      parsed.data.currency,
      parsed.data.unit,
      parsed.data.validFrom,
      parsed.data.validUntil ?? null,
    ],
  );
  await addAudit(user, "CREATE", "mission_rate", result.rows[0].id);
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/overtime-policies/{id}/approval", ["POST"], async (request, user) => {
  if (!hasPermission(user.roles, "admin:write") || !user.roles.includes("Administrator")) {
    return forbidden(request);
  }
  const body = await parseBody(request);
  const note = typeof body === "object" && body !== null && "note" in body ? body.note : undefined;
  if (typeof note !== "string" || note.trim().length < 5 || note.length > 1000) {
    return jsonResponse(
      400,
      {
        error: {
          code: "APPROVAL_NOTE_REQUIRED",
          message: "Un motif d’approbation est obligatoire.",
        },
      },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  if (!accountId) throw new Error("Compte Administrateur absent du référentiel.");
  const result = await getPool().query(
    `UPDATE overtime_policy SET approved_by = $1, approved_at = now()
     WHERE id = $2 AND created_by <> $1
     RETURNING id, name, version, approved_at AS "approvedAt"`,
    [accountId, request.params["id"]],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      409,
      {
        error: {
          code: "FOUR_EYES_REQUIRED",
          message: "La politique doit être approuvée par une personne autre que son créateur.",
        },
      },
      request,
    );
  }
  await addAudit(user, "APPROVE", "overtime_policy", result.rows[0].id, { note: note.trim() });
  return jsonResponse(200, { data: result.rows[0] }, request);
});

registerOperation("api/v1/leave-balances", ["GET"], async (request, user) => {
  if (!hasPermission(user.roles, "absence:read")) return forbidden(request);
  const employeeId = await getPool().query<{ id: string }>(
    "SELECT id FROM employee WHERE entra_oid = $1",
    [user.oid],
  );
  if (!employeeId.rows[0]) {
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
    `SELECT type.id AS "absenceTypeId", type.code, type.label,
       COALESCE(sum(ledger.amount_minutes), 0)::integer AS "balanceMinutes"
     FROM absence_type type
     LEFT JOIN leave_balance_ledger ledger
       ON ledger.absence_type_id = type.id AND ledger.employee_id = $1
     WHERE type.active = true
     GROUP BY type.id, type.code, type.label ORDER BY type.label`,
    [employeeId.rows[0].id],
  );
  return jsonResponse(200, { data: result.rows }, request);
});

registerOperation("api/v1/audit", ["GET"], async (request, user) => {
  if (!hasPermission(user.roles, "admin:write")) return forbidden(request);
  const entityType = request.query.get("entityType")?.slice(0, 100) ?? null;
  const entityId = request.query.get("entityId")?.slice(0, 100) ?? null;
  const result = await getPool().query(
    `SELECT log.id, actor.display_name AS "actorName", log.action,
       log.entity_type AS "entityType", log.entity_id AS "entityId",
       log.changes, log.correlation_id AS "correlationId", log.occurred_at AS "occurredAt"
     FROM audit_log log
     LEFT JOIN user_account actor ON actor.id = log.actor_user_id
     WHERE ($1::text IS NULL OR log.entity_type = $1)
       AND ($2::text IS NULL OR log.entity_id = $2)
     ORDER BY log.occurred_at DESC LIMIT 500`,
    [entityType, entityId],
  );
  return jsonResponse(200, { data: result.rows }, request);
});

registerOperation("api/v1/absence-types", ["GET", "POST"], async (request, user) => {
  if (request.method === "GET") {
    if (!hasPermission(user.roles, "absence:read")) return forbidden(request);
    const result = await getPool().query(
      "SELECT id, code, label, paid, active FROM absence_type WHERE active = true ORDER BY label",
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!hasPermission(user.roles, "admin:write")) return forbidden(request);
  const parsed = absenceTypeInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      { error: { code: "VALIDATION_ERROR", message: "Type d’absence invalide." } },
      request,
    );
  }
  const result = await getPool().query(
    `INSERT INTO absence_type (code, label, paid, active) VALUES ($1, $2, $3, $4)
     RETURNING id, code, label, paid, active`,
    [parsed.data.code, parsed.data.label, parsed.data.paid, parsed.data.active],
  );
  await addAudit(user, "CREATE", "absence_type", result.rows[0].id);
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/compensations", ["POST"], async (request, user) => {
  if (!user.roles.includes("Administrator")) return forbidden(request);
  const parsed = compensationInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      { error: { code: "VALIDATION_ERROR", message: "Rémunération invalide." } },
      request,
    );
  }
  const { employeeId, amountMinor, currency, validFrom, validUntil } = parsed.data;
  const accountId = await getAccountId(user.oid);
  if (!accountId) throw new Error("Compte Paie absent du référentiel.");
  const result = await getPool().query(
    `INSERT INTO employee_compensation
       (employee_id, reference_amount_minor, currency, valid_from, valid_until, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, employee_id AS "employeeId", currency, valid_from AS "validFrom",
       valid_until AS "validUntil"`,
    [employeeId, amountMinor, currency, validFrom, validUntil ?? null, accountId],
  );
  await addAudit(user, "CREATE", "employee_compensation", result.rows[0].id, {
    employeeId,
    currency,
    validFrom,
  });
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/payroll/periods", ["POST"], async (request, user) => {
  if (!hasPermission(user.roles, "payroll:write")) return forbidden(request);
  const body = await parseBody(request);
  const period =
    typeof body === "object" && body !== null && "period" in body ? body.period : undefined;
  if (typeof period !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_PERIOD", message: "Période attendue : AAAA-MM." } },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  if (!accountId) throw new Error("Compte Paie absent du référentiel.");
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const created = await client.query<{ id: string }>(
      `INSERT INTO payroll_period (period, created_by) VALUES ($1, $2)
       ON CONFLICT (period) DO UPDATE SET period = EXCLUDED.period
       RETURNING id`,
      [period, accountId],
    );
    const payrollPeriodId = created.rows[0]?.id;
    if (!payrollPeriodId) {
      throw new Error("Impossible d’initialiser la période de paie.");
    }
    await client.query(
      `INSERT INTO payroll_employee_item (payroll_period_id, employee_id)
       SELECT $1, id FROM employee WHERE status = 'ACTIVE'
       ON CONFLICT (payroll_period_id, employee_id) DO NOTHING`,
      [payrollPeriodId],
    );
    await client.query("COMMIT");
    await addAudit(user, "CREATE_OR_REFRESH", "payroll_period", payrollPeriodId, { period });
    return jsonResponse(201, { data: { id: payrollPeriodId, period } }, request);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

registerOperation("api/v1/payroll/periods/{period}/items", ["POST"], async (request, user) => {
  if (!hasPermission(user.roles, "payroll:write")) return forbidden(request);
  const period = request.params["period"];
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_PERIOD", message: "Période attendue : AAAA-MM." } },
      request,
    );
  }
  const body = await parseBody(request);
  const employeeId =
    typeof body === "object" && body !== null && "employeeId" in body ? body.employeeId : undefined;
  const workedMinutes =
    typeof body === "object" && body !== null && "workedMinutes" in body
      ? body.workedMinutes
      : undefined;
  const absenceMinutes =
    typeof body === "object" && body !== null && "absenceMinutes" in body
      ? body.absenceMinutes
      : undefined;
  if (
    typeof employeeId !== "string" ||
    typeof workedMinutes !== "number" ||
    !Number.isInteger(workedMinutes) ||
    workedMinutes < 0 ||
    typeof absenceMinutes !== "number" ||
    !Number.isInteger(absenceMinutes) ||
    absenceMinutes < 0
  ) {
    return jsonResponse(
      400,
      {
        error: {
          code: "INVALID_PAYROLL_ITEM",
          message: "Le collaborateur et les minutes validées doivent être fournis.",
        },
      },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  if (!accountId) throw new Error("Compte Paie absent du référentiel.");
  const result = await getPool().query(
    `UPDATE payroll_employee_item item
     SET approved_minutes = $3, absence_minutes = $4, state = 'APPROVED'
     FROM payroll_period period
     WHERE item.payroll_period_id = period.id AND period.period = $1 AND item.employee_id = $2
       AND EXISTS (
         SELECT 1 FROM employee_compensation c
         WHERE c.employee_id = item.employee_id AND c.valid_from <= (period.period || '-01')::date
           AND (c.valid_until IS NULL OR c.valid_until >= (period.period || '-01')::date)
       )
       AND NOT EXISTS (
         SELECT 1 FROM time_event pending
         WHERE pending.employee_id = item.employee_id AND pending.approval = 'PENDING'
           AND pending.occurred_at >= (period.period || '-01')::date
           AND pending.occurred_at < ((period.period || '-01')::date + interval '1 month')
       )
     RETURNING item.id, item.employee_id AS "employeeId", item.approved_minutes AS "workedMinutes",
       item.absence_minutes AS "absenceMinutes", item.state`,
    [period, employeeId, workedMinutes, absenceMinutes],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      409,
      {
        error: {
          code: "PAYROLL_ITEM_BLOCKED",
          message:
            "Initialisez la période, vérifiez la rémunération à la date d’effet et assurez-vous que les pointages sont validés.",
        },
      },
      request,
    );
  }
  await getPool().query(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, changes)
     VALUES ($1, 'VALIDATE', 'payroll_employee_item', $2, $3)`,
    [
      accountId,
      result.rows[0].id,
      JSON.stringify({ period, employeeId, workedMinutes, absenceMinutes }),
    ],
  );
  return jsonResponse(200, { data: result.rows[0] }, request);
});

registerOperation("api/v1/payroll/variables", ["POST"], async (request, user) => {
  if (!hasPermission(user.roles, "payroll:write")) return forbidden(request);
  const parsed = payrollVariableSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      { error: { code: "VALIDATION_ERROR", message: "Élément variable invalide." } },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  if (!accountId) throw new Error("Compte Paie absent du référentiel.");
  const result = await getPool().query(
    `INSERT INTO payroll_variable
       (payroll_employee_item_id, kind, amount_minor, currency, description, created_by)
     SELECT item.id, $3, $4, $5, $6, $7
     FROM payroll_employee_item item
     JOIN payroll_period period ON period.id = item.payroll_period_id
     WHERE period.period = $1 AND item.employee_id = $2
     RETURNING id, kind, amount_minor AS "amountMinor", currency, state`,
    [
      parsed.data.period,
      parsed.data.employeeId,
      parsed.data.kind,
      parsed.data.amountMinor,
      parsed.data.currency,
      parsed.data.description,
      accountId,
    ],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      {
        error: {
          code: "PAYROLL_ITEM_NOT_FOUND",
          message: "La période ou le collaborateur n’est pas préparé.",
        },
      },
      request,
    );
  }
  await addAudit(user, "CREATE", "payroll_variable", result.rows[0].id, {
    kind: parsed.data.kind,
    employeeId: parsed.data.employeeId,
    period: parsed.data.period,
  });
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/payroll/variables/{id}/decision", ["PATCH"], async (request, user) => {
  if (!hasPermission(user.roles, "payroll:write")) return forbidden(request);
  const body = await parseBody(request);
  if (
    typeof body !== "object" ||
    body === null ||
    !("decision" in body) ||
    (body.decision !== "APPROVED" && body.decision !== "REJECTED")
  ) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_DECISION", message: "Décision invalide." } },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  const result = await getPool().query(
    `UPDATE payroll_variable SET state = $1, approved_by = $2, approved_at = now()
     WHERE id = $3 AND state = 'PENDING'
     RETURNING id, state, approved_at AS "approvedAt"`,
    [body.decision, accountId, request.params["id"]],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      { error: { code: "NOT_FOUND", message: "Élément variable introuvable ou déjà traité." } },
      request,
    );
  }
  await addAudit(user, "DECIDE", "payroll_variable", result.rows[0].id, {
    decision: body.decision,
  });
  return jsonResponse(200, { data: result.rows[0] }, request);
});

registerOperation("api/v1/payroll/rules", ["GET", "POST"], async (request, user) => {
  if (request.method === "GET") {
    if (!hasPermission(user.roles, "payroll:read")) return forbidden(request);
    const result = await getPool().query(
      `SELECT rs.id, rs.name, rs.version, rs.source,
         rs.effective_from AS "effectiveFrom", rs.effective_until AS "effectiveUntil",
         creator.entra_oid AS "createdByOid", approval.approved_at AS "approvedAt",
         approver.entra_oid AS "approvedByOid"
       FROM payroll_rule_set rs
       JOIN user_account creator ON creator.id = rs.created_by
       LEFT JOIN LATERAL (
         SELECT approved_by, approved_at FROM payroll_rule_approval
         WHERE rule_set_id = rs.id ORDER BY approved_at DESC LIMIT 1
       ) approval ON true
       LEFT JOIN user_account approver ON approver.id = approval.approved_by
       ORDER BY rs.name, rs.version DESC`,
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!hasPermission(user.roles, "admin:write")) return forbidden(request);
  const parsed = payrollRuleSetInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      { error: { code: "VALIDATION_ERROR", message: "Ensemble de règles invalide." } },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  if (!accountId) throw new Error("Compte Administrateur absent du référentiel.");
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO payroll_rule_set (name, version, source, effective_from, effective_until, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        parsed.data.name,
        parsed.data.version,
        parsed.data.source,
        parsed.data.effectiveFrom,
        parsed.data.effectiveUntil ?? null,
        accountId,
      ],
    );
    const ruleSetId = inserted.rows[0]?.id;
    if (!ruleSetId) {
      throw new Error("Impossible de créer la version des règles de paie.");
    }
    for (const rule of parsed.data.rules) {
      await client.query(
        "INSERT INTO payroll_rule (rule_set_id, rule_key, parameters) VALUES ($1, $2, $3)",
        [ruleSetId, rule.key, JSON.stringify(rule.parameters)],
      );
    }
    await client.query("COMMIT");
    await addAudit(user, "CREATE", "payroll_rule_set", ruleSetId, {
      version: parsed.data.version,
      source: parsed.data.source,
      effectiveFrom: parsed.data.effectiveFrom,
    });
    return jsonResponse(
      201,
      { data: { id: ruleSetId, name: parsed.data.name, version: parsed.data.version } },
      request,
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

registerOperation("api/v1/payroll/rules/{id}/approval", ["POST"], async (request, user) => {
  if (!user.roles.some((role) => ["Administrator", "Paie"].includes(role)))
    return forbidden(request);
  const body = await parseBody(request);
  const note = typeof body === "object" && body !== null && "note" in body ? body.note : undefined;
  if (typeof note !== "string" || note.trim().length < 5 || note.length > 1000) {
    return jsonResponse(
      400,
      {
        error: {
          code: "APPROVAL_NOTE_REQUIRED",
          message: "Un motif d’approbation est obligatoire.",
        },
      },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  if (!accountId) throw new Error("Compte utilisateur absent du référentiel.");
  const result = await getPool().query(
    `INSERT INTO payroll_rule_approval (rule_set_id, approved_by, approval_note)
     SELECT rs.id, $2, $3 FROM payroll_rule_set rs
     WHERE rs.id = $1 AND rs.created_by <> $2
     RETURNING id, rule_set_id AS "ruleSetId", approved_at AS "approvedAt"`,
    [request.params["id"], accountId, note.trim()],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      409,
      {
        error: {
          code: "FOUR_EYES_REQUIRED",
          message:
            "La règle doit exister et être approuvée par une autre personne que son créateur.",
        },
      },
      request,
    );
  }
  await addAudit(user, "APPROVE", "payroll_rule_set", request.params["id"] ?? "", {
    note: note.trim(),
  });
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/users/{oid}/roles", ["GET", "POST"], async (request, user) => {
  if (!hasPermission(user.roles, "admin:write")) return forbidden(request);
  const oid = request.params["oid"];
  if (!oid || oid.length > 128) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_USER", message: "Identifiant Entra invalide." } },
      request,
    );
  }
  if (request.method === "GET") {
    const result = await getPool().query(
      `SELECT a.role, a.scope_employee_id AS "scopeEmployeeId", a.assigned_at AS "assignedAt"
       FROM role_assignment a JOIN user_account u ON u.id = a.user_id WHERE u.entra_oid = $1
       ORDER BY a.role`,
      [oid],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  const body = await parseBody(request);
  const selectedRole =
    typeof body === "object" && body !== null && "role" in body ? body.role : undefined;
  const selectedDisplayName =
    typeof body === "object" && body !== null && "displayName" in body
      ? body.displayName
      : undefined;
  if (
    typeof selectedRole !== "string" ||
    !roles.some((role) => role === selectedRole) ||
    (selectedDisplayName !== undefined && typeof selectedDisplayName !== "string")
  ) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_ROLE", message: "Rôle ou nom utilisateur invalide." } },
      request,
    );
  }
  const actorId = await getAccountId(user.oid);
  const target = await getPool().query<{ id: string }>(
    `INSERT INTO user_account (entra_oid, display_name) VALUES ($1, $2)
     ON CONFLICT (entra_oid) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING id`,
    [oid, selectedDisplayName ?? "Utilisateur provisionné"],
  );
  const targetUserId = target.rows[0]?.id;
  if (!targetUserId) {
    throw new Error("Impossible de créer le compte utilisateur.");
  }
  const result = await getPool().query(
    `INSERT INTO role_assignment (user_id, role, assigned_by)
     VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING
     RETURNING role, assigned_at AS "assignedAt"`,
    [targetUserId, selectedRole, actorId],
  );
  await addAudit(user, "ASSIGN_ROLE", "user_account", oid, { role: selectedRole });
  return jsonResponse(
    201,
    { data: result.rows[0] ?? { role: selectedRole, alreadyAssigned: true } },
    request,
  );
});

registerOperation("api/v1/overtime-policies", ["GET", "POST"], async (request, user) => {
  if (request.method === "GET") {
    if (!hasPermission(user.roles, "time:read")) return forbidden(request);
    const result = await getPool().query(
      `SELECT p.id, p.name, p.version, p.weekly_threshold_minutes AS "weeklyThresholdMinutes",
        daily_threshold_minutes AS "dailyThresholdMinutes", effective_from AS "effectiveFrom",
        p.source, p.approved_at AS "approvedAt", creator.entra_oid AS "createdByOid"
       FROM overtime_policy p JOIN user_account creator ON creator.id = p.created_by
       ORDER BY effective_from DESC`,
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!hasPermission(user.roles, "admin:write")) return forbidden(request);
  const body = await parseBody(request);
  const weeklyThresholdMinutes =
    typeof body === "object" && body !== null && "weeklyThresholdMinutes" in body
      ? body.weeklyThresholdMinutes
      : undefined;
  const dailyThresholdMinutes =
    typeof body === "object" && body !== null && "dailyThresholdMinutes" in body
      ? body.dailyThresholdMinutes
      : undefined;
  const name = typeof body === "object" && body !== null && "name" in body ? body.name : undefined;
  const source =
    typeof body === "object" && body !== null && "source" in body ? body.source : undefined;
  const effectiveFrom =
    typeof body === "object" && body !== null && "effectiveFrom" in body
      ? body.effectiveFrom
      : undefined;
  if (
    typeof weeklyThresholdMinutes !== "number" ||
    !Number.isInteger(weeklyThresholdMinutes) ||
    weeklyThresholdMinutes <= 0 ||
    (dailyThresholdMinutes !== undefined &&
      (typeof dailyThresholdMinutes !== "number" ||
        !Number.isInteger(dailyThresholdMinutes) ||
        dailyThresholdMinutes <= 0)) ||
    typeof name !== "string" ||
    name.trim().length === 0 ||
    typeof source !== "string" ||
    source.trim().length === 0 ||
    typeof effectiveFrom !== "string" ||
    !Number.isFinite(Date.parse(effectiveFrom))
  ) {
    return jsonResponse(
      400,
      {
        error: {
          code: "INVALID_POLICY",
          message: "La politique doit avoir des seuils configurés, une source et une date d’effet.",
        },
      },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  const result = await getPool().query(
    `INSERT INTO overtime_policy
       (name, version, weekly_threshold_minutes, daily_threshold_minutes, effective_from, source, created_by)
     VALUES (
       $1, (SELECT COALESCE(max(version), 0) + 1 FROM overtime_policy WHERE name = $1),
       $2, $3, $4, $5, $6
     )
     RETURNING id, name, version, weekly_threshold_minutes AS "weeklyThresholdMinutes",
       daily_threshold_minutes AS "dailyThresholdMinutes", effective_from AS "effectiveFrom"`,
    [
      name.trim(),
      weeklyThresholdMinutes,
      dailyThresholdMinutes ?? null,
      effectiveFrom,
      source.trim(),
      accountId,
    ],
  );
  await addAudit(user, "CREATE", "overtime_policy", result.rows[0].id, {
    version: result.rows[0].version,
    source: source.trim(),
    effectiveFrom,
  });
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/interactions", ["POST"], async (request, user) => {
  if (!hasPermission(user.roles, "clients:write")) return forbidden(request);
  const body = await parseBody(request);
  const clientId =
    typeof body === "object" && body !== null && "clientId" in body ? body.clientId : undefined;
  const subject =
    typeof body === "object" && body !== null && "subject" in body ? body.subject : undefined;
  const externalReference =
    typeof body === "object" && body !== null && "externalReference" in body
      ? body.externalReference
      : undefined;
  const employeeId =
    typeof body === "object" && body !== null && "employeeId" in body ? body.employeeId : undefined;
  const accountId = await getAccountId(user.oid);
  if (
    (typeof clientId !== "string" && typeof employeeId !== "string") ||
    (typeof clientId === "string" && typeof employeeId === "string") ||
    typeof subject !== "string" ||
    subject.trim().length === 0 ||
    subject.length > 200 ||
    (externalReference !== undefined &&
      (typeof externalReference !== "string" || externalReference.length > 500))
  ) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_INTERACTION", message: "La liaison de courriel est invalide." } },
      request,
    );
  }
  const result = await getPool().query(
    `INSERT INTO client_interaction
       (client_id, employee_id, interaction_type, subject, external_reference, occurred_at, created_by)
     VALUES ($1, $2, 'OUTLOOK_EMAIL_LINK', $3, $4, now(), $5)
     RETURNING id, client_id AS "clientId", employee_id AS "employeeId", subject, occurred_at AS "occurredAt"`,
    [clientId ?? null, employeeId ?? null, subject.trim(), externalReference ?? null, accountId],
  );
  await addAudit(user, "LINK_EMAIL_METADATA", "client_interaction", result.rows[0].id);
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/timesheets", ["GET", "POST"], async (request, user) => {
  const employeeId = await getPool().query<{ id: string }>(
    "SELECT id FROM employee WHERE entra_oid = $1",
    [user.oid],
  );
  const canViewOrganization = user.roles.some((role) => ["Administrator", "RH"].includes(role));
  const canViewTeam = user.roles.includes("Manager");
  if (!employeeId.rows[0] && !canViewOrganization) {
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
    const result = await getPool().query(
      `SELECT t.id, t.employee_id AS "employeeId", e.display_name AS "employeeName",
         t.period_start AS "periodStart", t.period_end AS "periodEnd",
         t.worked_minutes AS "workedMinutes", t.overtime_minutes AS "overtimeMinutes",
         t.approval, t.approved_at AS "approvedAt"
       FROM timesheet_period t JOIN employee e ON e.id = t.employee_id
       WHERE $1::boolean OR t.employee_id = $2 OR e.manager_id = $2
       ORDER BY t.period_start DESC LIMIT 200`,
      [canViewOrganization, employeeId.rows[0]?.id ?? null],
    );
    if (!canViewOrganization && !canViewTeam && employeeId.rows[0]) {
      return jsonResponse(
        200,
        { data: result.rows.filter((row) => row["employeeId"] === employeeId.rows[0]?.id) },
        request,
      );
    }
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!employeeId.rows[0] || !hasPermission(user.roles, "time:write")) return forbidden(request);
  const parsed = timesheetPeriodInputSchema.safeParse(await parseBody(request));
  if (!parsed.success) {
    return jsonResponse(
      400,
      {
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Période invalide.",
        },
      },
      request,
    );
  }
  const { periodStart, periodEnd } = parsed.data;
  const policyResult = await getPool().query<{
    id: string;
    weekly_threshold_minutes: number;
    daily_threshold_minutes: number | null;
    approved_at: Date | null;
  }>(
    `SELECT policy.id, policy.weekly_threshold_minutes, policy.daily_threshold_minutes,
       policy.approved_at
     FROM overtime_policy policy
     WHERE policy.effective_from <= $1::date AND policy.approved_at IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM overtime_policy newer
         WHERE newer.name = policy.name AND newer.version > policy.version
           AND newer.effective_from <= $1::date AND newer.approved_at IS NOT NULL
       )`,
    [periodStart],
  );
  if (policyResult.rows.length !== 1 || !policyResult.rows[0]?.approved_at) {
    return jsonResponse(
      409,
      {
        error: {
          code: "TIME_POLICY_BLOCKED",
          message:
            "La politique d’heures doit être unique, sourcée et approuvée pour cette période.",
        },
      },
      request,
    );
  }
  const eventsResult = await getPool().query<{
    event_type: string;
    occurred_at: Date;
    approval: string;
  }>(
    `SELECT event_type, occurred_at, approval FROM time_event
     WHERE employee_id = $1 AND occurred_at >= $2::date
       AND occurred_at < ($3::date + interval '1 day')
     ORDER BY occurred_at`,
    [employeeId.rows[0].id, periodStart, periodEnd],
  );
  if (eventsResult.rows.some((event) => event.approval === "PENDING")) {
    return jsonResponse(
      409,
      {
        error: {
          code: "TIME_APPROVAL_PENDING",
          message: "Les événements doivent être validés par le manager avant le relevé.",
        },
      },
      request,
    );
  }
  const eventsByDay = new Map<string, { type: string; occurredAt: string }[]>();
  for (const event of eventsResult.rows.filter((entry) => entry.approval === "APPROVED")) {
    const day = event.occurred_at.toISOString().slice(0, 10);
    const dayEvents = eventsByDay.get(day) ?? [];
    dayEvents.push({ type: event.event_type, occurredAt: event.occurred_at.toISOString() });
    eventsByDay.set(day, dayEvents);
  }
  const dailyMinutes = [...eventsByDay.values()].map((dayEvents) =>
    calculateWorkedMinutes(dayEvents),
  );
  const workedMinutes = dailyMinutes.reduce((sum, minutes) => sum + minutes, 0);
  const policy = policyResult.rows[0];
  const totals = calculateTimesheetTotals(workedMinutes, {
    weeklyThresholdMinutes: policy.weekly_threshold_minutes,
    ...(policy.daily_threshold_minutes === null
      ? {}
      : {
          dailyThresholdMinutes: policy.daily_threshold_minutes,
          dailyWorkedMinutes: dailyMinutes,
        }),
  });
  const created = await getPool().query(
    `INSERT INTO timesheet_period
       (employee_id, period_start, period_end, worked_minutes, overtime_minutes, overtime_policy_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, employee_id AS "employeeId", period_start AS "periodStart",
       period_end AS "periodEnd", worked_minutes AS "workedMinutes",
       overtime_minutes AS "overtimeMinutes", approval`,
    [
      employeeId.rows[0].id,
      periodStart,
      periodEnd,
      totals.workedMinutes,
      totals.overtimeMinutes,
      policy.id,
    ],
  );
  await addAudit(user, "SUBMIT", "timesheet_period", created.rows[0].id, {
    periodStart,
    periodEnd,
    workedMinutes: totals.workedMinutes,
    overtimeMinutes: totals.overtimeMinutes,
  });
  return jsonResponse(201, { data: created.rows[0] }, request);
});

registerOperation("api/v1/timesheets/{id}/decision", ["PATCH"], async (request, user) => {
  if (!hasPermission(user.roles, "time:approve")) return forbidden(request);
  const organizationReviewer = user.roles.some((role) => ["Administrator", "RH"].includes(role));
  const managerId = organizationReviewer
    ? null
    : (
        await getPool().query<{ id: string }>("SELECT id FROM employee WHERE entra_oid = $1", [
          user.oid,
        ])
      ).rows[0]?.id;
  if (!organizationReviewer && (!managerId || !user.roles.includes("Manager")))
    return forbidden(request);
  const body = await parseBody(request);
  const decision =
    typeof body === "object" && body !== null && "decision" in body ? body.decision : undefined;
  if (decision !== "APPROVED" && decision !== "REJECTED") {
    return jsonResponse(
      400,
      { error: { code: "INVALID_DECISION", message: "Décision invalide." } },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  const result = await getPool().query(
    `UPDATE timesheet_period t SET approval = $1, approved_by = $2, approved_at = now()
     WHERE t.id = $3 AND t.approval = 'PENDING'
       AND ($4::uuid IS NULL OR EXISTS (
         SELECT 1 FROM employee e WHERE e.id = t.employee_id AND e.manager_id = $4
       ))
     RETURNING t.id, t.employee_id AS "employeeId", t.approval, t.approved_at AS "approvedAt"`,
    [decision, accountId, request.params["id"], managerId ?? null],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      {
        error: { code: "NOT_FOUND", message: "Relevé introuvable, hors périmètre ou déjà traité." },
      },
      request,
    );
  }
  await addAudit(user, "DECIDE", "timesheet_period", result.rows[0].id, { decision });
  return jsonResponse(200, { data: result.rows[0] }, request);
});

registerOperation("api/v1/follow-up-tasks", ["GET", "POST"], async (request, user) => {
  const employeeId = await getPool().query<{ id: string }>(
    "SELECT id FROM employee WHERE entra_oid = $1",
    [user.oid],
  );
  if (!employeeId.rows[0]) {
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
    const result = await getPool().query(
      `SELECT id, client_id AS "clientId", title, due_at AS "dueAt", status
       FROM follow_up_task WHERE assigned_employee_id = $1 ORDER BY due_at NULLS LAST LIMIT 100`,
      [employeeId.rows[0].id],
    );
    return jsonResponse(200, { data: result.rows }, request);
  }
  if (!hasPermission(user.roles, "clients:write")) return forbidden(request);
  const body = await parseBody(request);
  const clientId =
    typeof body === "object" && body !== null && "clientId" in body ? body.clientId : undefined;
  const title =
    typeof body === "object" && body !== null && "title" in body ? body.title : undefined;
  const dueAt =
    typeof body === "object" && body !== null && "dueAt" in body ? body.dueAt : undefined;
  if (
    typeof clientId !== "string" ||
    typeof title !== "string" ||
    title.trim().length === 0 ||
    title.length > 200 ||
    (dueAt !== undefined && (typeof dueAt !== "string" || !Number.isFinite(Date.parse(dueAt))))
  ) {
    return jsonResponse(
      400,
      { error: { code: "INVALID_TASK", message: "Tâche de suivi invalide." } },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  const result = await getPool().query(
    `INSERT INTO follow_up_task (client_id, assigned_employee_id, title, due_at, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, client_id AS "clientId", title, due_at AS "dueAt", status`,
    [clientId, employeeId.rows[0].id, title.trim(), dueAt ?? null, accountId],
  );
  await addAudit(user, "CREATE", "follow_up_task", result.rows[0].id);
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/privacy-requests", ["POST"], async (request, user) => {
  const body = await parseBody(request);
  const requestType =
    typeof body === "object" && body !== null && "requestType" in body
      ? body.requestType
      : undefined;
  if (requestType !== "EXPORT" && requestType !== "ERASURE") {
    return jsonResponse(
      400,
      { error: { code: "INVALID_PRIVACY_REQUEST", message: "Type de demande invalide." } },
      request,
    );
  }
  const employee = await getPool().query<{ id: string }>(
    "SELECT id FROM employee WHERE entra_oid = $1",
    [user.oid],
  );
  if (!employee.rows[0]) {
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
    `INSERT INTO privacy_request (employee_id, request_type, state)
     VALUES ($1, $2, 'PENDING') RETURNING id, request_type AS "requestType", state, requested_at AS "requestedAt"`,
    [employee.rows[0].id, requestType],
  );
  await addAudit(user, "CREATE", "privacy_request", result.rows[0].id, { requestType });
  return jsonResponse(201, { data: result.rows[0] }, request);
});

registerOperation("api/v1/privacy-requests/{id}/decision", ["PATCH"], async (request, user) => {
  if (!hasPermission(user.roles, "admin:write")) return forbidden(request);
  const body = await parseBody(request);
  const decision =
    typeof body === "object" && body !== null && "decision" in body ? body.decision : undefined;
  if (decision !== "APPROVED" && decision !== "REJECTED") {
    return jsonResponse(
      400,
      { error: { code: "INVALID_DECISION", message: "Décision invalide." } },
      request,
    );
  }
  const accountId = await getAccountId(user.oid);
  const result = await getPool().query(
    `UPDATE privacy_request SET state = $1, reviewed_by = $2, reviewed_at = now()
     WHERE id = $3 AND state = 'PENDING'
     RETURNING id, state, reviewed_at AS "reviewedAt"`,
    [decision, accountId, request.params["id"]],
  );
  if (!result.rows[0]) {
    return jsonResponse(
      404,
      { error: { code: "NOT_FOUND", message: "Demande non trouvée ou déjà traitée." } },
      request,
    );
  }
  await addAudit(user, "DECIDE", "privacy_request", result.rows[0].id, { decision });
  return jsonResponse(200, { data: result.rows[0] }, request);
});
