import { LayoutGrid, List } from "lucide-react";

export function ViewMode({
  label,
  list,
  onChange,
}: {
  label: string;
  list: boolean;
  onChange: (list: boolean) => void;
}) {
  return (
    <div className="view-mode" role="group" aria-label={label}>
      <button
        type="button"
        title="Плитка"
        aria-label="Плитка"
        aria-pressed={!list}
        onClick={() => onChange(false)}
      >
        <LayoutGrid size={19} aria-hidden="true" />
      </button>
      <button
        type="button"
        title="Список"
        aria-label="Список"
        aria-pressed={list}
        onClick={() => onChange(true)}
      >
        <List size={21} aria-hidden="true" />
      </button>
    </div>
  );
}
