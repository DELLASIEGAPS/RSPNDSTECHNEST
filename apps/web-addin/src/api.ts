import type { ApiError, ApiResponse } from "@crm-rspnds/shared";

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export async function apiRequest<T>(
  path: string,
  getAccessToken: () => Promise<string>,
  init: RequestInit = {},
): Promise<T> {
  const token = await getAccessToken();
  const baseUrl = import.meta.env["VITE_API_BASE_URL"] ?? "http://localhost:7071";
  const response = await fetch(new URL(`/api/v1${path}`, baseUrl), {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = (body as { error?: ApiError } | undefined)?.error;
    throw new ApiRequestError(
      error?.message ?? "La requête a échoué.",
      response.status,
      error?.code ?? "REQUEST_FAILED",
    );
  }
  return (body as ApiResponse<T>).data;
}
