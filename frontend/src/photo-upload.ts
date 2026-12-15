import { api } from "./admin-api";

export const photoFormats = ["image/jpeg", "image/png", "image/webp"];
export function photoError(files: File[]) {
  if (files.some((file) => file.size > 8 * 1024 * 1024))
    return "Максимальный размер фотографии — 8 МиБ.";
  if (files.some((file) => !photoFormats.includes(file.type)))
    return "Выберите файлы в формате JPEG, PNG или WebP.";
  return "";
}

export type UploadJob = {
  id: string;
  status: "pending" | "ready" | "failed";
  error?: string;
};

export async function startPhoto(
  path: string,
  file: File,
  signal?: AbortSignal,
) {
  const accepted = await api<UploadJob>(
    path,
    "POST",
    file,
    {
      "Content-Type": file.type,
      "X-Photo-Name": encodeURIComponent(file.name),
    },
    signal,
  );
  if (!accepted.id) throw new Error("Сервер не вернул номер задания.");
  return accepted.id;
}

export async function waitForPhoto<T extends UploadJob>(
  path: string,
  delayed: (message: string) => void,
  signal?: AbortSignal,
) {
  const started = performance.now();
  while (performance.now() - started < 60_000) {
    const timeout = AbortSignal.timeout(10_000);
    const result = await api<T>(
      path,
      "GET",
      undefined,
      undefined,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
    if (result.status !== "pending") return result;
    if (performance.now() - started >= 10_000)
      delayed(
        "Обработка задерживается. " + (result.error || "Проверяем статус…"),
      );
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(
    "За минуту обработка не завершилась. Возможно, обработчик приостановлен. Нажмите «Проверить обработку» без повторной загрузки файла.",
  );
}
