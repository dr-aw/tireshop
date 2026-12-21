export const catalogKinds = [
  {
    kind: "tyre",
    label: "Шины",
    singular: "Шина",
    slug: "tires",
    heading: "ГРУЗОВЫЕ ШИНЫ",
  },
  {
    kind: "wheel",
    label: "Диски",
    singular: "Диск",
    slug: "wheels",
    heading: "ГРУЗОВЫЕ ДИСКИ",
  },
  {
    kind: "battery",
    label: "АКБ",
    singular: "Аккумулятор",
    slug: "batteries",
    heading: "АККУМУЛЯТОРЫ",
  },
] as const;

export type CatalogKind = (typeof catalogKinds)[number]["kind"];
export function catalogKind(kind?: string) {
  return catalogKinds.find((entry) => entry.kind === kind);
}
