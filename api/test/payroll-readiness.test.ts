import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { checkPayrollReadiness } from "../src/services/payroll-readiness.js";

describe("API de préparation de paie", () => {
  it("bloque les collaborateurs sans feuille approuvée ni rémunération valable", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            id: "fictional-rules",
            name: "Règles de test",
            source: "Source de test",
            effective_from: "2026-01-01",
            approved_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            employee_id: "fictional-employee",
            approved_minutes: 0,
            absence_minutes: 0,
            state: null,
            has_compensation: false,
            has_pending_variables: true,
          },
        ],
      });

    const result = await checkPayrollReadiness({ query } as unknown as pg.Pool, "2026-01");

    expect(result.ready).toBe(false);
    expect(result.anomalies).toEqual(
      expect.arrayContaining([
        "La règle « Règles de test » doit être approuvée par une personne autorisée.",
        "Le champ obligatoire « fictional-employee.payrollItem » est manquant.",
        "Le champ obligatoire « fictional-employee.compensation » est manquant.",
        "Le champ obligatoire « fictional-employee.approvedHours » est manquant.",
        "Le champ obligatoire « fictional-employee.absenceMinutes » est manquant.",
      ]),
    );
    expect(result.ruleSetId).toBe("fictional-rules");
  });

  it("bloque plusieurs ensembles de règles applicables au même mois", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            id: "rules-a",
            name: "Règles A",
            source: "Source de test",
            effective_from: "2026-01-01",
            approved_at: new Date("2026-01-02T10:00:00Z"),
          },
          {
            id: "rules-b",
            name: "Règles B",
            source: "Autre source de test",
            effective_from: "2026-01-01",
            approved_at: new Date("2026-01-02T10:00:00Z"),
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const result = await checkPayrollReadiness({ query } as unknown as pg.Pool, "2026-01");

    expect(result.ready).toBe(false);
    expect(result.anomalies).toContain(
      "Plusieurs ensembles de règles sont applicables; une version unique doit être sélectionnée.",
    );
    expect(result.ruleSetId).toBeUndefined();
  });
});
