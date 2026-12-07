import { useRef } from "react";
import { BasketPhoto } from "./basket-photo";

export type AdminPhoto = { id: string; url: string };
export function AdminPhotos({
  photos,
  move,
}: {
  photos: AdminPhoto[];
  move: (photos: AdminPhoto[]) => void;
}) {
  const dragged = useRef<number | null>(null);
  function reorder(from: number, to: number) {
    if (from === to) return;
    const next = [...photos];
    next.splice(to, 0, ...next.splice(from, 1));
    move(next);
  }
  if (!photos.length) return null;
  return (
    <fieldset className="admin-photos">
      <legend>Фотографии</legend>
      {photos.map((photo, index) => (
        <div
          key={photo.id}
          className={index === 0 ? "main-photo" : ""}
          draggable
          onDragStart={() => {
            dragged.current = index;
          }}
          onDragEnd={() => {
            dragged.current = null;
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (dragged.current !== null) reorder(dragged.current, index);
            dragged.current = null;
          }}
        >
          <BasketPhoto
            id={photo.id}
            url={photo.url}
            name={`Фото ${index + 1}`}
            lookup={false}
            fallback={<span>Фото {index + 1}</span>}
          />
          {index === 0 ? (
            <strong>Основная</strong>
          ) : (
            <button type="button" onClick={() => reorder(index, 0)}>
              Сделать основной
            </button>
          )}
          <button
            type="button"
            disabled={!index}
            aria-label={`Переместить фото ${index + 1} раньше`}
            onClick={() => reorder(index, index - 1)}
          >
            ←
          </button>
          <button
            type="button"
            disabled={index === photos.length - 1}
            aria-label={`Переместить фото ${index + 1} позже`}
            onClick={() => reorder(index, index + 1)}
          >
            →
          </button>
        </div>
      ))}
    </fieldset>
  );
}
