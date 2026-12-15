import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { materialImageURL } from "./media-url";
import {
  photoFormats,
  photoError,
  startPhoto,
  waitForPhoto,
  type UploadJob,
} from "./photo-upload";

const path = "materials/photos";

export function MaterialImage({
  editor,
  canUpload,
  close,
}: {
  editor: Editor;
  canUpload: boolean;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File>();
  const [job, setJob] = useState<string>();
  const [url, setUrl] = useState("");
  const [alt, setAlt] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const fileError = file ? photoError([file]) : "";

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      request.current?.abort();
      element.close();
    };
  }, []);

  async function insert() {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError("");
    try {
      let src = url.trim();
      if (file) {
        setMessage("Загружаем изображение…");
        const id = job ?? (await startPhoto(path, file, signal));
        setJob(id);
        setMessage("Обрабатываем изображение…");
        const result = await waitForPhoto<UploadJob & { url?: string }>(
          path + "/status/" + encodeURIComponent(id),
          setMessage,
          signal,
        );
        if (result.status !== "ready" || !result.url?.startsWith("/media/")) {
          setJob(undefined);
          throw new Error(result.error || "Не удалось обработать изображение.");
        }
        src = result.url;
      }
      if (!materialImageURL(src))
        throw new Error(
          "Укажите прямую HTTPS-ссылку на файл или путь /media/.",
        );
      if (signal.aborted || editor.isDestroyed) return;
      dialog.current?.close();
      editor.chain().focus().setImage({ src, alt }).run();
      close();
    } catch (e) {
      if (!signal.aborted) {
        setError(
          e instanceof Error ? e.message : "Не удалось вставить изображение.",
        );
        setMessage("");
      }
    }
  }

  return (
    <dialog
      ref={dialog}
      className="material-image"
      aria-label="Вставить изображение"
      onCancel={close}
    >
      <h3>Изображение</h3>
      <fieldset disabled={!!message}>
        {canUpload && (
          <>
            <label>
              Файл изображения
              <input
                ref={fileInput}
                type="file"
                accept={photoFormats.join(",")}
                onChange={(e) => {
                  const selected = e.currentTarget.files?.[0];
                  setFile(selected);
                  setJob(undefined);
                  setError("");
                  if (selected) setUrl("");
                }}
              />
            </label>
            <small>
              JPEG, PNG или WebP до 8 МиБ. После загрузки файл доступен по
              прямой ссылке даже для черновика.
            </small>
          </>
        )}
        {file ? (
          <button
            type="button"
            onClick={() => {
              setFile(undefined);
              setJob(undefined);
              setError("");
              if (fileInput.current) fileInput.current.value = "";
            }}
          >
            Убрать файл
          </button>
        ) : (
          <label>
            Адрес
            <input
              placeholder={canUpload ? "Или укажите ссылку" : "https://…"}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
        )}
        <label>
          Описание изображения
          <input value={alt} onChange={(e) => setAlt(e.target.value)} />
        </label>
      </fieldset>
      {message && <p role="status">{message}</p>}
      {(fileError || error) && <p role="alert">{fileError || error}</p>}
      <div className="material-actions">
        <button
          type="button"
          className="admin-primary"
          disabled={!!message || (!file && !url.trim()) || !!fileError}
          onClick={() => void insert()}
        >
          {job
            ? "Проверить обработку"
            : file
              ? "Загрузить и вставить"
              : "Вставить"}
        </button>
        <button type="button" onClick={close}>
          Закрыть
        </button>
      </div>
    </dialog>
  );
}
