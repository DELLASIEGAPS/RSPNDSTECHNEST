import type { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { getAllowedOrigins } from "../config.js";
import { AuthenticationError, authenticate, type AuthenticatedUser } from "../auth/authenticate.js";
import { getPool } from "../db.js";
import { roles } from "@crm-rspnds/shared";

export function jsonResponse(
  status: number,
  body: unknown,
  request: HttpRequest,
): HttpResponseInit {
  const requestOrigin = request.headers.get("origin");
  const allowedOrigins = getAllowedOrigins();
  const corsOrigin =
    requestOrigin && allowedOrigins.includes(requestOrigin) ? requestOrigin : undefined;

  return {
    status,
    jsonBody: body,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(corsOrigin
        ? {
            "Access-Control-Allow-Origin": corsOrigin,
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
            Vary: "Origin",
          }
        : {}),
    },
  };
}

export function createHandler(
  callback: (
    request: HttpRequest,
    user: AuthenticatedUser,
    context: InvocationContext,
  ) => Promise<HttpResponseInit>,
  requiredRole?: string,
) {
  return async (request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    const requestId = request.headers.get("x-correlation-id") ?? crypto.randomUUID();
    try {
      if (request.method === "OPTIONS") {
        return jsonResponse(200, {}, request);
      }
      const user = await authenticate(request.headers.get("authorization"));
      const pool = getPool();
      const account = await pool.query<{ id: string; roles_initialized: boolean }>(
        `INSERT INTO user_account (entra_oid, display_name) VALUES ($1, $2)
         ON CONFLICT (entra_oid) DO UPDATE SET display_name = EXCLUDED.display_name
         RETURNING id, roles_initialized`,
        [user.oid, user.name],
      );
      const accountId = account.rows[0]?.id;
      if (!accountId) {
        throw new Error("Impossible de résoudre le compte utilisateur.");
      }
      if (!account.rows[0]?.roles_initialized) {
        const validRoles = user.roles.filter((role) =>
          roles.some((knownRole) => knownRole === role),
        );
        for (const role of validRoles) {
          await pool.query(
            "INSERT INTO role_assignment (user_id, role) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            [accountId, role],
          );
        }
        await pool.query("UPDATE user_account SET roles_initialized = true WHERE id = $1", [
          accountId,
        ]);
      }
      const currentAssignments = await pool.query<{ role: string }>(
        "SELECT role FROM role_assignment WHERE user_id = $1",
        [accountId],
      );
      const effectiveUser: AuthenticatedUser = {
        ...user,
        roles: currentAssignments.rows.map((assignment) => assignment.role),
      };
      if (
        requiredRole &&
        !effectiveUser.roles.includes(requiredRole) &&
        !effectiveUser.roles.includes("Administrator")
      ) {
        return jsonResponse(
          403,
          {
            error: {
              code: "FORBIDDEN",
              message: "Votre rôle ne permet pas cette action.",
              requestId,
            },
          },
          request,
        );
      }
      return await callback(request, effectiveUser, context);
    } catch (error) {
      if (error instanceof AuthenticationError) {
        return jsonResponse(
          401,
          { error: { code: "UNAUTHORIZED", message: error.message, requestId } },
          request,
        );
      }
      if (error instanceof RequestValidationError) {
        return jsonResponse(
          400,
          { error: { code: "VALIDATION_ERROR", message: error.message, requestId } },
          request,
        );
      }
      context.error("Échec du traitement de la requête.", { requestId, error });
      return jsonResponse(
        500,
        {
          error: { code: "INTERNAL_ERROR", message: "Une erreur interne est survenue.", requestId },
        },
        request,
      );
    }
  };
}

export class RequestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequestValidationError";
  }
}
