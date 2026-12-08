import { useEffect, useLayoutEffect, useRef, type PointerEvent } from "react";
import { BasketPhoto } from "./basket-photo";

export type AdminPhoto = { id: string; url: string };
export function AdminPhotos({
  photos,
  move,
}: {
  photos: AdminPhoto[];
  move: (photos: AdminPhoto[]) => void;
}) {
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), [photos]);

  const gridRef = useRef<HTMLDivElement>(null);
  const releasePositions = useRef<Map<Element, DOMRect> | null>(null);
  useLayoutEffect(() => {
    const positions = releasePositions.current;
    releasePositions.current = null;
    if (!positions) return;
    for (const [item, before] of positions) {
      const after = item.getBoundingClientRect();
      item.animate(
        [
          {
            transform: `translate(${before.x - after.x}px, ${before.y - after.y}px)`,
          },
          { transform: "none" },
        ],
        { duration: 150, easing: "ease-out" },
      );
    }
  }, [photos]);

  function reorder(from: number, to: number) {
    if (from === to) return;
    const next = [...photos];
    next.splice(to, 0, ...next.splice(from, 1));
    move(next);
  }

  function start(event: PointerEvent<HTMLDivElement>, from: number) {
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      photos.length < 2 ||
      cancel.current
    )
      return;
    const handle = event.currentTarget;
    const pointer = event.pointerId;
    const card = handle.parentElement!;
    const grid = gridRef.current!;
    const cards = Array.from(grid.children) as HTMLElement[];
    cards.forEach((item) =>
      item.getAnimations().forEach((animation) => animation.cancel()),
    );
    const slots = cards.map((item) => ({
      x: item.offsetLeft,
      y: item.offsetTop,
    }));
    const bounds = card.getBoundingClientRect();
    const grabX = event.clientX - bounds.left;
    const grabY = event.clientY - bounds.top;
    let x = event.clientX,
      y = event.clientY,
      target = from,
      frame = 0;

    function paint() {
      frame = 0;
      const origin = grid.getBoundingClientRect();
      const left = x - origin.left - grabX;
      const top = y - origin.top - grabY;
      card.style.transform = `translate3d(${left - slots[from].x}px,${top - slots[from].y}px,0)`;
      let nearest = from,
        distance = Infinity;
      slots.forEach((slot, i) => {
        const d = (slot.x - left) ** 2 + (slot.y - top) ** 2;
        if (d < distance) {
          nearest = i;
          distance = d;
        }
      });
      if (nearest === target) return;
      target = nearest;
      cards.forEach((item, i) => {
        if (i === from) return;
        const dest =
          i > from && i <= target ? i - 1 : i < from && i >= target ? i + 1 : i;
        item.style.transform = `translate3d(${slots[dest].x - slots[i].x}px,${slots[dest].y - slots[i].y}px,0)`;
      });
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function track(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointer) return;
      x = e.clientX;
      y = e.clientY;
      schedule();
    }
    function stop() {
      cancel.current = null;
      cancelAnimationFrame(frame);
      handle.removeEventListener("pointermove", track);
      handle.removeEventListener("pointerup", drop);
      handle.removeEventListener("lostpointercapture", stop);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", stop);
      window.removeEventListener("keydown", escape);
      if (handle.hasPointerCapture(pointer))
        handle.releasePointerCapture(pointer);
      delete grid.dataset.sorting;
      delete card.dataset.dragging;
      cards.forEach((item) => item.style.removeProperty("transform"));
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") stop();
    }
    function drop(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointer) return;
      cancelAnimationFrame(frame);
      x = e.clientX;
      y = e.clientY;
      paint();
      if (
        target !== from &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        releasePositions.current = new Map(
          cards.map((item) => [item, item.getBoundingClientRect()]),
        );
      }
      stop();
      reorder(from, target);
    }
    handle.setPointerCapture(pointer);
    grid.dataset.sorting = "";
    card.dataset.dragging = "";
    cancel.current = stop;
    handle.addEventListener("pointermove", track);
    handle.addEventListener("pointerup", drop);
    handle.addEventListener("lostpointercapture", stop);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", stop);
    window.addEventListener("keydown", escape);
  }

  if (!photos.length) return null;
  return (
    <fieldset className="admin-photos">
      <legend>Фотографии</legend>
      <div ref={gridRef} className="admin-photo-grid">
        {photos.map((photo, index) => (
          <div key={photo.id} className={index === 0 ? "main-photo" : ""}>
            <div
              className="admin-photo-frame"
              onPointerDown={(e) => start(e, index)}
              onDragStart={(e) => e.preventDefault()}
            >
              <BasketPhoto
                id={photo.id}
                url={photo.url}
                name={`Фото ${index + 1}`}
                lookup={false}
                fallback={<span>Фото {index + 1}</span>}
              />
            </div>
            {index === 0 ? (
              <strong>Основная</strong>
            ) : (
              <button type="button" onClick={() => reorder(index, 0)}>
                Сделать основной
              </button>
            )}
            <div className="admin-photo-arrows">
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
          </div>
        ))}
      </div>
    </fieldset>
  );
}
