import type {
  PayrollReadiness,
  PayrollReadinessInput,
  TimesheetPolicyInput,
  TimesheetTotals,
} from "./model.js";

export function calculateWorkedMinutes(
  events: readonly { type: string; occurredAt: string }[],
): number {
  const sortedEvents = [...events].sort(
    (left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt),
  );
  let arrival: number | undefined;
  let breakStartedAt: number | undefined;
  let breakMinutes = 0;
  let workedMinutes = 0;
  let previousTime: number | undefined;

  for (const event of sortedEvents) {
    const time = Date.parse(event.occurredAt);
    if (!Number.isFinite(time)) {
      throw new Error("Un événement de pointage contient une date invalide.");
    }
    if (previousTime !== undefined && time <= previousTime) {
      throw new Error(
        "Les événements de pointage doivent avoir des heures distinctes et ordonnées.",
      );
    }
    previousTime = time;

    switch (event.type) {
      case "ARRIVAL":
        if (arrival !== undefined) {
          throw new Error("Une arrivée est déjà enregistrée pour cette période.");
        }
        arrival = time;
        break;
      case "BREAK_START":
        if (arrival === undefined || breakStartedAt !== undefined) {
          throw new Error("Le début de pause ne correspond pas à un pointage valide.");
        }
        breakStartedAt = time;
        break;
      case "BREAK_END":
        if (breakStartedAt === undefined) {
          throw new Error("La reprise exige un début de pause enregistré.");
        }
        breakMinutes += Math.max(0, Math.round((time - breakStartedAt) / 60_000));
        breakStartedAt = undefined;
        break;
      case "DEPARTURE":
        if (arrival === undefined || breakStartedAt !== undefined) {
          throw new Error("Le départ exige une arrivée et une pause terminée.");
        }
        workedMinutes += Math.max(0, Math.round((time - arrival) / 60_000)) - breakMinutes;
        arrival = undefined;
        breakMinutes = 0;
        break;
      default:
        throw new Error("Type d’événement de pointage non reconnu.");
    }
  }

  if (arrival !== undefined || breakStartedAt !== undefined) {
    throw new Error("La période de pointage comporte une arrivée ou une pause non clôturée.");
  }
  return Math.max(0, workedMinutes);
}

export function calculateTimesheetTotals(
  workedMinutes: number,
  policy: TimesheetPolicyInput,
): TimesheetTotals {
  if (!Number.isFinite(workedMinutes) || workedMinutes < 0) {
    throw new Error("Le total des heures doit être positif ou nul.");
  }
  if (!Number.isFinite(policy.weeklyThresholdMinutes) || policy.weeklyThresholdMinutes <= 0) {
    throw new Error("Le seuil hebdomadaire doit être configuré et supérieur à zéro.");
  }
  if (
    policy.dailyThresholdMinutes !== undefined &&
    (!Number.isFinite(policy.dailyThresholdMinutes) || policy.dailyThresholdMinutes <= 0)
  ) {
    throw new Error("Le seuil journalier doit être supérieur à zéro lorsqu’il est défini.");
  }

  let dailyOvertime = 0;
  if (policy.dailyThresholdMinutes !== undefined) {
    if (!policy.dailyWorkedMinutes) {
      throw new Error("Les heures journalières sont requises pour appliquer le seuil journalier.");
    }
    if (
      policy.dailyWorkedMinutes.some(
        (minutes) => !Number.isFinite(minutes) || minutes < 0 || minutes > 24 * 60,
      )
    ) {
      throw new Error("Une durée journalière est invalide.");
    }
    dailyOvertime = policy.dailyWorkedMinutes.reduce(
      (total, minutes) => total + Math.max(0, minutes - policy.dailyThresholdMinutes!),
      0,
    );
  }
  const overtimeMinutes = Math.max(
    dailyOvertime,
    Math.max(0, workedMinutes - policy.weeklyThresholdMinutes),
  );
  return {
    workedMinutes,
    overtimeMinutes,
    regularMinutes: workedMinutes - overtimeMinutes,
  };
}

export function getPayrollReadiness(input: PayrollReadinessInput): PayrollReadiness {
  const anomalies = Object.entries(input.requiredFields)
    .filter(([, value]) => value === null || value === "" || value === false)
    .map(([field]) => `Le champ obligatoire « ${field} » est manquant.`);

  if (input.rules.length === 0) {
    anomalies.push("Aucune règle de paie versionnée n’est configurée.");
  }
  if (input.rules.length > 1) {
    anomalies.push(
      "Plusieurs ensembles de règles sont applicables; une version unique doit être sélectionnée.",
    );
  }
  for (const rule of input.rules) {
    if (rule.source.trim() === "") {
      anomalies.push(`La source de la règle « ${rule.name} » est manquante.`);
    }
    if (rule.approvedAt === null) {
      anomalies.push(`La règle « ${rule.name} » doit être approuvée par une personne autorisée.`);
    }
    if (!Number.isFinite(Date.parse(rule.effectiveFrom))) {
      anomalies.push(`La date d’effet de la règle « ${rule.name} » est invalide.`);
    }
    if (rule.approvedAt !== null && !Number.isFinite(Date.parse(rule.approvedAt))) {
      anomalies.push(`La date d’approbation de la règle « ${rule.name} » est invalide.`);
    }
  }

  return { ready: anomalies.length === 0, anomalies };
}
