export const roles = [
  "Administrator",
  "RH",
  "Paie",
  "Manager",
  "Collaborateur",
  "LectureSeule",
] as const;

export type Role = (typeof roles)[number];

export type Permission =
  | "dashboard:read"
  | "clients:read"
  | "clients:write"
  | "employees:read"
  | "employees:write"
  | "compensation:read"
  | "time:read"
  | "time:write"
  | "time:approve"
  | "absence:read"
  | "absence:write"
  | "absence:approve"
  | "payroll:read"
  | "payroll:write"
  | "payroll:issue"
  | "payslips:read"
  | "admin:write";

export const rolePermissions: Readonly<Record<Role, readonly Permission[]>> = {
  Administrator: [
    "dashboard:read",
    "clients:read",
    "clients:write",
    "employees:read",
    "employees:write",
    "compensation:read",
    "time:read",
    "time:write",
    "time:approve",
    "absence:read",
    "absence:write",
    "absence:approve",
    "payroll:read",
    "payroll:write",
    "payroll:issue",
    "payslips:read",
    "admin:write",
  ],
  RH: [
    "dashboard:read",
    "clients:read",
    "clients:write",
    "employees:read",
    "employees:write",
    "time:read",
    "time:approve",
    "absence:read",
    "absence:approve",
  ],
  Paie: [
    "dashboard:read",
    "employees:read",
    "compensation:read",
    "time:read",
    "absence:read",
    "payroll:read",
    "payroll:write",
    "payroll:issue",
    "payslips:read",
  ],
  Manager: [
    "dashboard:read",
    "clients:read",
    "employees:read",
    "time:read",
    "time:approve",
    "absence:read",
    "absence:approve",
  ],
  Collaborateur: [
    "dashboard:read",
    "time:read",
    "time:write",
    "absence:read",
    "absence:write",
    "payslips:read",
  ],
  LectureSeule: ["dashboard:read", "clients:read", "employees:read", "time:read", "absence:read"],
};

export function hasPermission(userRoles: readonly string[], permission: Permission): boolean {
  return userRoles.some((role): boolean => {
    const knownRole = roles.find((candidate) => candidate === role);
    return knownRole !== undefined && rolePermissions[knownRole].includes(permission);
  });
}

export type TimeEventType = "ARRIVAL" | "BREAK_START" | "BREAK_END" | "DEPARTURE";
export type ApprovalState = "PENDING" | "APPROVED" | "REJECTED";
export type AbsenceState = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";

export interface TimeEventInput {
  type: TimeEventType;
  occurredAt: string;
  correctionReason?: string;
}

export interface OvertimePolicy {
  weeklyThresholdMinutes: number;
  dailyThresholdMinutes?: number;
}

export interface TimesheetPolicyInput {
  weeklyThresholdMinutes: number;
  dailyThresholdMinutes?: number;
  dailyWorkedMinutes?: readonly number[];
}

export interface TimesheetTotals {
  workedMinutes: number;
  overtimeMinutes: number;
  regularMinutes: number;
}

export interface PayrollReadinessInput {
  requiredFields: Readonly<Record<string, string | number | boolean | null>>;
  rules: readonly {
    name: string;
    source: string;
    effectiveFrom: string;
    approvedAt: string | null;
  }[];
}

export interface PayrollReadiness {
  ready: boolean;
  anomalies: string[];
}

export interface ApiError {
  code: string;
  message: string;
  correlationId?: string;
}

export interface ApiResponse<T> {
  data: T;
}
