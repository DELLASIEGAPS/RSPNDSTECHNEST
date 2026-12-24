import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { getRequiredEnvironment } from "../config.js";

export interface AuthenticatedUser {
  oid: string;
  roles: readonly string[];
  name: string;
}

let keySet: ReturnType<typeof createRemoteJWKSet> | undefined;

function getKeySet(tenantId: string): ReturnType<typeof createRemoteJWKSet> {
  keySet ??= createRemoteJWKSet(
    new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`),
  );
  return keySet;
}

function getBearerToken(header: string | null): string | undefined {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1];
}

function getRoles(payload: JWTPayload): readonly string[] {
  const roles = payload["roles"];
  return Array.isArray(roles)
    ? roles.filter((role): role is string => typeof role === "string")
    : [];
}

export async function authenticate(authorization: string | null): Promise<AuthenticatedUser> {
  const token = getBearerToken(authorization);
  if (!token) {
    throw new AuthenticationError("Un jeton d’accès Microsoft Entra ID est requis.");
  }

  const tenantId = getRequiredEnvironment("ENTRA_TENANT_ID");
  const audience = getRequiredEnvironment("ENTRA_API_AUDIENCE");
  const issuer = `https://login.microsoftonline.com/${tenantId}/v2.0`;
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, getKeySet(tenantId), { audience, issuer }));
  } catch {
    throw new AuthenticationError("Le jeton Microsoft Entra ID est invalide ou expiré.");
  }
  const oid = payload["oid"];
  if (typeof oid !== "string" || oid.length === 0) {
    throw new AuthenticationError("Le jeton ne contient pas l’identifiant utilisateur attendu.");
  }

  return {
    oid,
    roles: getRoles(payload),
    name: typeof payload["name"] === "string" ? payload["name"] : "Utilisateur",
  };
}

export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthenticationError";
  }
}
