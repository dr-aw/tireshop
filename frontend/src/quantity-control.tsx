// Both catalog and checkout use the same limits. Reaching one never removes a
// line: deletion is a separate action, so a stray click cannot lose the item.
export function QuantityControl({
  value,
  disabled,
  label,
  onChange,
  max = 10000,
}: {
  value: number;
  disabled: boolean;
  label: string;
  onChange: (value: number) => void;
  max?: number;
}) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button
        type="button"
        aria-label={`Уменьшить: ${label}`}
        disabled={disabled || value <= 1}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <input
        aria-label={label}
        type="number"
        min="1"
        max={max}
        step="1"
        value={value}
        disabled={disabled}
        onChange={(e) =>
          onChange(
            Math.max(1, Math.min(max, Math.trunc(Number(e.target.value)) || 1)),
          )
        }
      />
      <button
        type="button"
        aria-label={`Увеличить: ${label}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}
