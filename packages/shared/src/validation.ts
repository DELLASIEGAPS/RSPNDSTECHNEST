import { z } from "zod";

export const clientInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  registrationNumber: z.string().trim().max(32).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
});

export const clientContactInputSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  email: z.string().email().max(254).optional(),
  phone: z.string().trim().max(40).optional(),
  title: z.string().trim().max(100).optional(),
});

export const clientAddressInputSchema = z.object({
  label: z.string().trim().min(1).max(80),
  street: z.string().trim().min(1).max(200),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(100),
  countryCode: z.string().length(2).toUpperCase(),
});

export const clientContractInputSchema = z
  .object({
    reference: z.string().trim().min(1).max(100),
    startsOn: z.string().date(),
    endsOn: z.string().date().nullable().optional(),
    status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
  })
  .refine((value) => !value.endsOn || value.endsOn >= value.startsOn, {
    message: "La fin de contrat doit être postérieure au début.",
    path: ["endsOn"],
  });

export const employeeInputSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  workEmail: z.string().email().max(254),
  entraOid: z.string().trim().min(1).max(128).optional(),
  managerId: z.string().uuid().nullable().optional(),
  employmentStart: z.string().date(),
  employmentEnd: z.string().date().nullable().optional(),
  contractType: z.string().trim().min(1).max(80),
  weeklyContractMinutes: z.number().int().positive().max(10080),
  status: z.enum(["ACTIVE", "LEFT"]).default("ACTIVE"),
});

export const timeEventInputSchema = z.object({
  type: z.enum(["ARRIVAL", "BREAK_START", "BREAK_END", "DEPARTURE"]),
  occurredAt: z.string().datetime({ offset: true }),
  correctionReason: z.string().trim().min(5).max(1000).optional(),
});

export const absenceInputSchema = z
  .object({
    absenceTypeId: z.string().uuid(),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    reason: z.string().trim().max(1000).optional(),
  })
  .refine((value) => Date.parse(value.endsAt) > Date.parse(value.startsAt), {
    message: "La fin de l’absence doit être postérieure au début.",
    path: ["endsAt"],
  });

export const decisionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  reason: z.string().trim().min(5).max(1000).optional(),
});

export const payrollVariableSchema = z.object({
  employeeId: z.string().uuid(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  kind: z.string().trim().min(1).max(80),
  amountMinor: z.number().int(),
  currency: z.string().length(3).toUpperCase(),
  description: z.string().trim().min(1).max(500),
});

export const missionInputSchema = z
  .object({
    clientId: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    startsOn: z.string().date(),
    endsOn: z.string().date().nullable().optional(),
    status: z.enum(["DRAFT", "ACTIVE", "COMPLETED", "CANCELLED"]).default("DRAFT"),
  })
  .refine((value) => !value.endsOn || value.endsOn >= value.startsOn, {
    message: "La fin de mission doit être postérieure au début.",
    path: ["endsOn"],
  });

export const missionAssignmentInputSchema = z
  .object({
    employeeId: z.string().uuid(),
    startsOn: z.string().date(),
    endsOn: z.string().date().nullable().optional(),
  })
  .refine((value) => !value.endsOn || value.endsOn >= value.startsOn, {
    message: "La fin d’affectation doit être postérieure au début.",
    path: ["endsOn"],
  });

export const missionRateInputSchema = z
  .object({
    rateMinor: z.number().int().nonnegative(),
    currency: z.string().length(3).toUpperCase(),
    unit: z.enum(["HOUR", "DAY"]),
    validFrom: z.string().date(),
    validUntil: z.string().date().nullable().optional(),
  })
  .refine((value) => !value.validUntil || value.validUntil >= value.validFrom, {
    message: "La fin de validité doit être postérieure au début.",
    path: ["validUntil"],
  });

export const compensationInputSchema = z
  .object({
    employeeId: z.string().uuid(),
    amountMinor: z.number().int().nonnegative(),
    currency: z.string().length(3).toUpperCase(),
    validFrom: z.string().date(),
    validUntil: z.string().date().nullable().optional(),
  })
  .refine((value) => !value.validUntil || value.validUntil >= value.validFrom, {
    message: "La fin de validité doit être postérieure au début.",
    path: ["validUntil"],
  });

export const absenceTypeInputSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Z0-9_-]+$/),
  label: z.string().trim().min(1).max(100),
  paid: z.boolean(),
  active: z.boolean().default(true),
});

export const payrollRuleSetInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    version: z.number().int().positive(),
    source: z.string().trim().min(1).max(1000),
    effectiveFrom: z.string().date(),
    effectiveUntil: z.string().date().nullable().optional(),
    rules: z
      .array(
        z.object({
          key: z.string().trim().min(1).max(100),
          parameters: z.record(z.string(), z.unknown()),
        }),
      )
      .min(1),
  })
  .refine((value) => !value.effectiveUntil || value.effectiveUntil >= value.effectiveFrom, {
    message: "La fin de validité doit être postérieure au début.",
    path: ["effectiveUntil"],
  });

export const overtimePolicyInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  weeklyThresholdMinutes: z.number().int().positive().max(10080),
  dailyThresholdMinutes: z.number().int().positive().max(1440).optional(),
  effectiveFrom: z.string().date(),
  source: z.string().trim().min(1).max(1000),
});

export const timesheetPeriodInputSchema = z
  .object({
    periodStart: z.string().date(),
    periodEnd: z.string().date(),
  })
  .refine(
    (value) => {
      const start = new Date(`${value.periodStart}T00:00:00Z`);
      const end = new Date(`${value.periodEnd}T00:00:00Z`);
      const durationDays = (end.getTime() - start.getTime()) / 86_400_000;
      return start.getUTCDay() === 1 && end.getUTCDay() === 0 && durationDays === 6;
    },
    {
      message: "La période doit correspondre à une semaine complète du lundi au dimanche.",
      path: ["periodEnd"],
    },
  );
