import { app } from "@azure/functions";
import PDFDocument from "pdfkit";
import { hasPermission } from "@crm-rspnds/shared";
import { getPool } from "./db.js";
import { createHandler } from "./http/responses.js";
import { csvCell } from "./services/csv.js";
import type { AuthenticatedUser } from "./auth/authenticate.js";

interface TimesheetExportRow {
  display_name: string;
  period_start: string;
  period_end: string;
  worked_minutes: number;
  overtime_minutes: number;
  approval: string;
}

function dateOnly(value: string): string {
  return value.slice(0, 10);
}

function csvFile(rows: readonly TimesheetExportRow[]): string {
  const header = [
    "Collaborateur",
    "Début de période",
    "Fin de période",
    "Minutes travaillées",
    "Minutes supplémentaires",
    "Validation",
  ];
  return [
    header.map(csvCell).join(";"),
    ...rows.map((row) =>
      [
        row.display_name,
        dateOnly(row.period_start),
        dateOnly(row.period_end),
        row.worked_minutes,
        row.overtime_minutes,
        row.approval,
      ]
        .map((value) => csvCell(value ?? ""))
        .join(";"),
    ),
  ].join("\r\n");
}

async function pdfFile(rows: readonly TimesheetExportRow[], from: string, to: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const document = new PDFDocument({ size: "A4", margin: 40 });
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
    document.fontSize(18).text("Relevé de temps validé");
    document.moveDown();
    document.fontSize(10).text(`Période demandée : ${from} au ${to}`);
    document.moveDown();
    for (const row of rows) {
      document.text(
        `${row.display_name} — ${dateOnly(row.period_start)} au ` +
          `${dateOnly(row.period_end)} : ${row.worked_minutes} min, ` +
          `${row.overtime_minutes} min supplémentaires (${row.approval})`,
      );
    }
    document.end();
  });
}

app.http("export_timesheets", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "api/v1/exports/timesheets",
  handler: createHandler(async (request, user: AuthenticatedUser) => {
    if (!hasPermission(user.roles, "time:read")) {
      return { status: 403, jsonBody: { error: { code: "FORBIDDEN", message: "Accès refusé." } } };
    }
    const from = request.query.get("from");
    const to = request.query.get("to");
    const validDate = (value: string | null): value is string => {
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsedDate = new Date(`${value}T00:00:00Z`);
      return (
        Number.isFinite(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === value
      );
    };
    if (!validDate(from) || !validDate(to) || to < from) {
      return {
        status: 400,
        jsonBody: {
          error: { code: "INVALID_RANGE", message: "Les dates ISO from et to sont requises." },
        },
      };
    }

    const employee = await getPool().query<{ id: string }>(
      "SELECT id FROM employee WHERE entra_oid = $1",
      [user.oid],
    );
    const isOrganizationReader = user.roles.some((role) => ["Administrator", "RH"].includes(role));
    const isManager = user.roles.includes("Manager");
    if (!employee.rows[0] && !isOrganizationReader) {
      return {
        status: 403,
        jsonBody: {
          error: {
            code: "EMPLOYEE_NOT_LINKED",
            message: "Aucun profil collaborateur n’est associé.",
          },
        },
      };
    }
    const result = await getPool().query<TimesheetExportRow>(
      `SELECT e.display_name, t.period_start, t.period_end, t.worked_minutes,
         t.overtime_minutes, t.approval
       FROM timesheet_period t JOIN employee e ON e.id = t.employee_id
       WHERE t.period_start >= $1::date AND t.period_end <= $2::date
         AND t.approval = 'APPROVED'
         AND ($3::boolean OR t.employee_id = $4 OR ($5::boolean AND e.manager_id = $4))
       ORDER BY e.display_name, t.period_start LIMIT 2000`,
      [from, to, isOrganizationReader, employee.rows[0]?.id ?? null, isManager],
    );
    if (request.query.get("format") === "pdf") {
      const body = await pdfFile(result.rows, from, to);
      return {
        status: 200,
        body,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="releve-${from}-${to}.pdf"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      };
    }
    return {
      status: 200,
      body: `\uFEFF${csvFile(result.rows)}`,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="releve-${from}-${to}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    };
  }),
});

app.http("export_mission_summary", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "api/v1/missions/{id}/summary",
  handler: createHandler(async (request, user: AuthenticatedUser) => {
    if (!hasPermission(user.roles, "clients:read")) {
      return {
        status: 403,
        jsonBody: { error: { code: "FORBIDDEN", message: "Accès refusé." } },
      };
    }
    const period = request.query.get("period");
    if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      return {
        status: 400,
        jsonBody: { error: { code: "INVALID_PERIOD", message: "Période attendue : AAAA-MM." } },
      };
    }
    const employee = await getPool().query<{ id: string }>(
      "SELECT id FROM employee WHERE entra_oid = $1",
      [user.oid],
    );
    const isOrganizationReader = user.roles.some((role) => ["Administrator", "RH"].includes(role));
    const isManager = user.roles.includes("Manager");
    if (!employee.rows[0] && !isOrganizationReader) {
      return {
        status: 403,
        jsonBody: {
          error: {
            code: "EMPLOYEE_NOT_LINKED",
            message: "Aucun profil collaborateur n’est associé.",
          },
        },
      };
    }
    const result = await getPool().query<{
      mission_title: string;
      employee_name: string;
      period_start: string;
      period_end: string;
      worked_minutes: number;
      worked_days: number;
      rate_minor: number | null;
      currency: string | null;
      rate_unit: string | null;
    }>(
      `SELECT m.title AS mission_title, e.display_name AS employee_name,
         t.period_start::text AS period_start, t.period_end::text AS period_end,
         t.worked_minutes, COALESCE(days.worked_days, 0)::integer AS worked_days,
         rate.rate_minor, rate.currency, rate.unit AS rate_unit
       FROM timesheet_period t
       JOIN employee e ON e.id = t.employee_id
       JOIN mission_assignment assignment ON assignment.employee_id = e.id
         AND assignment.starts_on <= t.period_end
         AND (assignment.ends_on IS NULL OR assignment.ends_on >= t.period_start)
       JOIN mission m ON m.id = assignment.mission_id AND m.id = $1
       LEFT JOIN LATERAL (
         SELECT rate_minor, currency, unit
         FROM mission_rate
         WHERE mission_id = m.id
           AND valid_from <= t.period_start
           AND (valid_until IS NULL OR valid_until >= t.period_end)
         ORDER BY valid_from DESC LIMIT 1
       ) rate ON true
       LEFT JOIN LATERAL (
         SELECT count(DISTINCT event.occurred_at::date) AS worked_days
         FROM time_event event
         WHERE event.employee_id = e.id AND event.approval = 'APPROVED'
           AND event.event_type = 'ARRIVAL'
           AND event.occurred_at::date BETWEEN t.period_start AND t.period_end
       ) days ON true
       WHERE t.approval = 'APPROVED'
         AND t.period_start >= ($2 || '-01')::date
         AND t.period_end < (($2 || '-01')::date + interval '1 month')
         AND ($3::boolean OR e.id = $4 OR ($5::boolean AND e.manager_id = $4))
       ORDER BY e.display_name, t.period_start LIMIT 1000`,
      [request.params["id"], period, isOrganizationReader, employee.rows[0]?.id ?? null, isManager],
    );
    if (
      result.rows.some(
        (row) =>
          row.rate_minor === null ||
          row.currency === null ||
          row.rate_unit === null ||
          (row.rate_unit === "DAY" && row.worked_days === 0),
      )
    ) {
      return {
        status: 409,
        jsonBody: {
          error: {
            code: "MISSION_RATE_MISSING",
            message:
              "Un tarif approuvé, valable sur toute la semaine, et des jours travaillés sont requis pour chaque affectation.",
          },
        },
      };
    }
    const rows = result.rows;
    const header = [
      "Mission",
      "Collaborateur",
      "Début",
      "Fin",
      "Unités validées",
      "Unité",
      "Tarif unitaire mineur",
      "Montant préparatoire mineur",
      "Devise",
    ];
    const csv = [
      header.map(csvCell).join(";"),
      ...rows.map((row) =>
        [
          row.mission_title,
          row.employee_name,
          dateOnly(row.period_start),
          dateOnly(row.period_end),
          row.rate_unit === "DAY" ? row.worked_days : (row.worked_minutes / 60).toFixed(2),
          row.rate_unit,
          Number(row.rate_minor),
          Math.round(
            (row.rate_unit === "DAY" ? row.worked_days : row.worked_minutes / 60) *
              Number(row.rate_minor),
          ),
          row.currency ?? "",
        ]
          .map((value) => csvCell(value ?? ""))
          .join(";"),
      ),
    ].join("\r\n");
    if (request.query.get("format") === "pdf") {
      const body = await new Promise<Buffer>((resolve, reject) => {
        const document = new PDFDocument({ size: "A4", margin: 40 });
        const chunks: Buffer[] = [];
        document.on("data", (chunk: Buffer) => chunks.push(chunk));
        document.on("end", () => resolve(Buffer.concat(chunks)));
        document.on("error", reject);
        document.fontSize(18).text("Récapitulatif préparatoire de mission");
        document.moveDown();
        document.fontSize(10).text(`Période : ${period}`);
        document.text("Document préparatoire; ne constitue pas une facture définitive.");
        document.moveDown();
        for (const row of rows) {
          document.text(
            `${row.mission_title} — ${row.employee_name} — ${dateOnly(row.period_start)} au ` +
              `${dateOnly(row.period_end)} — ${
                row.rate_unit === "DAY"
                  ? `${row.worked_days} j`
                  : `${(row.worked_minutes / 60).toFixed(2)} h`
              } — ` +
              `${Math.round(
                (row.rate_unit === "DAY" ? row.worked_days : row.worked_minutes / 60) *
                  Number(row.rate_minor),
              )} ` +
              `${row.currency ?? ""}`,
          );
        }
        document.end();
      });
      return {
        status: 200,
        body,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="mission-${period}.pdf"`,
          "Cache-Control": "no-store",
        },
      };
    }
    return {
      status: 200,
      body: `\uFEFF${csv}`,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="mission-${period}.csv"`,
        "Cache-Control": "no-store",
      },
    };
  }),
});
