export const catalogKinds = [
  {
    kind: "tyre",
    label: "Шины",
    singular: "Шина",
    cardLabel: "Грузовая шина",
    slug: "tires",
    heading: "ГРУЗОВЫЕ ШИНЫ",
  },
  {
    kind: "wheel",
    label: "Диски",
    singular: "Диск",
    cardLabel: "Грузовой диск",
    slug: "wheels",
    heading: "ГРУЗОВЫЕ ДИСКИ",
  },
  {
    kind: "battery",
    label: "АКБ",
    singular: "Аккумулятор",
    cardLabel: "Аккумулятор",
    slug: "batteries",
    heading: "АККУМУЛЯТОРЫ",
  },
] as const;

export type CatalogKind = (typeof catalogKinds)[number]["kind"];
export function catalogKind(kind?: string) {
  return catalogKinds.find((entry) => entry.kind === kind);
}
