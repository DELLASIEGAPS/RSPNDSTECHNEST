import type pg from "pg";
import type { z } from "zod";
import type { clientInputSchema } from "@crm-rspnds/shared";

export type ClientInput = z.infer<typeof clientInputSchema>;

export interface ClientRepository {
  list(search?: string): Promise<readonly Record<string, unknown>[]>;
  create(input: ClientInput): Promise<Record<string, unknown>>;
}

export function createClientRepository(pool: pg.Pool): ClientRepository {
  return {
    async list(search) {
      const result = await pool.query(
        `SELECT id, name, registration_number AS "registrationNumber", status, created_at AS "createdAt"
         FROM client
         WHERE ($1::text IS NULL OR name ILIKE '%' || $1 || '%')
         ORDER BY name
         LIMIT 100`,
        [search ?? null],
      );
      return result.rows;
    },
    async create(input) {
      const result = await pool.query(
        `INSERT INTO client (name, registration_number, status)
         VALUES ($1, $2, $3)
         RETURNING id, name, registration_number AS "registrationNumber", status, created_at AS "createdAt"`,
        [input.name, input.registrationNumber ?? null, input.status],
      );
      return result.rows[0] as Record<string, unknown>;
    },
  };
}
