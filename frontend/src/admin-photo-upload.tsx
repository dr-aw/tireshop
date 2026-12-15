import { useImperativeHandle, type Ref, useState } from "react";
import { APIError } from "./admin-api";
import type { AdminPhoto } from "./admin-photos";

import {
  photoFormats,
  photoError,
  startPhoto,
  waitForPhoto,
  type UploadJob,
} from "./photo-upload";

type PhotoJob = UploadJob & {
  version: number;
  photos: AdminPhoto[];
};

export function AdminPhotoUpload({
  createUploadRef,
  productId,
  version,
  photoCount,
  dirty,
  busy,
  run,
  apply,
  lock,
  reload,
}: {
  createUploadRef: Ref<{
    hasFiles: boolean;
    upload: (version: number) => Promise<void>;
  }>;
  productId: string;
  version: number;
  photoCount: number;
  dirty: boolean;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  apply: (result: PhotoJob) => void;
  lock: (locked: boolean) => void;
  reload: () => Promise<void>;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [jobId, setJobId] = useState<string>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const path = `products/${productId}/photos`;

  function requireReload() {
    setConflict(true);
    lock(true);
    setError("Версия товара изменилась. Обновите данные перед продолжением.");
  }

  useImperativeHandle(createUploadRef, () => ({
    hasFiles: files.length > 0,
    upload,
  }));

  async function upload(initialVersion = version) {
    setError("");
    let expectedVersion = initialVersion;
    let previousCount: number | undefined = version ? photoCount : undefined;
    let activeJob = jobId;
    for (const [index, file] of files.entries()) {
      setMessage(`${index + 1} из ${files.length} · ${file.name}`);
      try {
        if (!activeJob) {
          activeJob = await startPhoto(path, file);
          setJobId(activeJob);
          lock(true);
        }
        const result = await waitForPhoto<PhotoJob>(
          path + "/" + encodeURIComponent(activeJob),
          (message) => setMessage(file.name + " · " + message),
        );
        if (result.status === "failed") {
          setJobId(undefined);
          lock(false);
          throw new Error(result.error || "Не удалось обработать фотографию.");
        }
        if (result.status !== "ready" || !Array.isArray(result.photos)) {
          throw new Error("Некорректный ответ сервера о загрузке фото.");
        }
        // Adopting a later version could let this draft overwrite concurrent edits.
        const added =
          previousCount === undefined
            ? result.version - expectedVersion
            : result.photos.length - previousCount;
        if (
          (added !== 0 && added !== 1) ||
          result.version !== expectedVersion + added
        ) {
          requireReload();
          return;
        }
        apply(result);
        expectedVersion = result.version;
        previousCount = result.photos.length;
        setFiles(files.slice(index + 1));
        setJobId(undefined);
        activeJob = undefined;
        lock(false);
      } catch (e) {
        setMessage(file.name);
        if (e instanceof APIError) {
          if (e.status === 401) throw e;
          if (e.status === 409) {
            requireReload();
            return;
          }
        }
        const reason =
          e instanceof Error ? e.message : "Не удалось загрузить фото.";
        if (
          activeJob &&
          (e instanceof APIError ||
            e instanceof TypeError ||
            e instanceof DOMException)
        ) {
          setError(
            `Не удалось получить статус от catalog. ${e instanceof APIError ? reason : "Проверьте соединение."} Нажмите «Проверить обработку».`,
          );
        } else {
          setError(reason);
        }
        return;
      }
    }
    setMessage(`Фотографии добавлены · ${files.length}`);
  }

  return (
    <fieldset disabled={busy}>
      <legend>Загрузка фотографий</legend>
      {conflict ? (
        <button type="button" onClick={() => void run(reload)}>
          Обновить данные товара
        </button>
      ) : dirty && version > 0 ? (
        <p>Сохраните изменения товара перед загрузкой фотографий.</p>
      ) : (
        <>
          <label>
            Загрузить файл (JPEG, PNG или WebP)
            <input
              type="file"
              accept={photoFormats.join(",")}
              multiple
              disabled={!!jobId}
              onChange={(e) => {
                const selected = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = "";
                setMessage("");
                const error = photoError(selected);
                setFiles(error ? [] : selected);
                setError(error);
              }}
            />
          </label>
          {files.length > 0 && (
            <>
              <p>{files.map((file) => file.name).join(", ")}</p>
              {version === 0 ? (
                <p>Фотографии загрузятся при сохранении товара.</p>
              ) : (
                <button type="button" onClick={() => void run(upload)}>
                  {jobId
                    ? "Проверить обработку"
                    : error
                      ? "Повторить загрузку"
                      : "Загрузить фотографии"}
                </button>
              )}
            </>
          )}
        </>
      )}
      <p role="status">{message}</p>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
