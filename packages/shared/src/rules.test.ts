import { describe, expect, it } from "vitest";
import { calculateTimesheetTotals, calculateWorkedMinutes, getPayrollReadiness } from "./rules.js";

describe("calculs du temps", () => {
  it("soustrait la pause et ordonne les événements par horodatage", () => {
    const worked = calculateWorkedMinutes([
      { type: "DEPARTURE", occurredAt: "2026-01-05T17:00:00Z" },
      { type: "BREAK_END", occurredAt: "2026-01-05T13:00:00Z" },
      { type: "ARRIVAL", occurredAt: "2026-01-05T09:00:00Z" },
      { type: "BREAK_START", occurredAt: "2026-01-05T12:00:00Z" },
    ]);

    expect(worked).toBe(420);
  });

  it("applique le seuil hebdomadaire fourni sans inventer de règle", () => {
    expect(calculateTimesheetTotals(2_500, { weeklyThresholdMinutes: 2_400 })).toEqual({
      workedMinutes: 2_500,
      overtimeMinutes: 100,
      regularMinutes: 2_400,
    });
  });

  it("bloque les règles de paie sans approbation humaine", () => {
    const result = getPayrollReadiness({
      requiredFields: { employeeId: "demo", grossReference: 0 },
      rules: [
        {
          name: "Règle fictive",
          source: "Source de test",
          effectiveFrom: "2026-01-01",
          approvedAt: null,
        },
      ],
    });

    expect(result.ready).toBe(false);
    expect(result.anomalies).toContain(
      "La règle « Règle fictive » doit être approuvée par une personne autorisée.",
    );
  });

  it("rejette une reprise de pause sans pause commencée", () => {
    expect(() =>
      calculateWorkedMinutes([{ type: "BREAK_END", occurredAt: "2026-01-05T13:00:00Z" }]),
    ).toThrow("La reprise exige un début de pause enregistré.");
  });

  it("rejette une période sans départ ou une transition à la même heure", () => {
    expect(() =>
      calculateWorkedMinutes([{ type: "ARRIVAL", occurredAt: "2026-01-05T09:00:00Z" }]),
    ).toThrow("La période de pointage comporte une arrivée ou une pause non clôturée.");
    expect(() =>
      calculateWorkedMinutes([
        { type: "ARRIVAL", occurredAt: "2026-01-05T09:00:00Z" },
        { type: "DEPARTURE", occurredAt: "2026-01-05T09:00:00Z" },
      ]),
    ).toThrow("Les événements de pointage doivent avoir des heures distinctes et ordonnées.");
  });

  it("applique un seuil quotidien paramétré aux durées de chaque journée", () => {
    expect(
      calculateTimesheetTotals(540, {
        weeklyThresholdMinutes: 2_400,
        dailyThresholdMinutes: 480,
        dailyWorkedMinutes: [540],
      }),
    ).toEqual({ workedMinutes: 540, overtimeMinutes: 60, regularMinutes: 480 });
  });
});
