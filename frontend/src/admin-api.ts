export class APIError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const file = body instanceof File;
  const response = await fetch(`/api/admin/${path}`, {
    method,
    signal,
    credentials: "same-origin",
    headers: {
      "Content-Type": file
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "application/json",
      "X-Admin-Request": "1",
      ...headers,
    },
    body: body === undefined ? undefined : file ? body : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new APIError(
      data?.error?.message || `Запрос не выполнен (HTTP ${response.status})`,
      response.status,
      data?.error?.code,
    );
  if (data === null)
    throw new APIError("Некорректный ответ сервера", response.status);
  return data;
}
