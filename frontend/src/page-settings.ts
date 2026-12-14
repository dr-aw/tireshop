import { DomUtils, parseDocument } from "htmlparser2";

export const defaultContacts = {
  address: "г. Иркутск, ул. Олега Кошевого, 63,\nбаза «Саяны»",
  phone: "+7 925 634-03-99\n+7 902 762-51-64",
  hours: "Пн–Сб: 10:00–17:00\nВс: по договорённости",
  max_url:
    "https://max.ru/u/f9LHodD0cOIhCr6cQVaeSQA4LhkcMxoaO7IRakvnCvEfSosUO3AtwjGvlCw",
  telegram_url: "https://t.me/marksv95",
  whatsapp_url: "https://wa.me/79027625164",
};
export const defaultTags = [
  "20+ лет на рынке",
  "Прямые поставки из Японии",
  "Узкая специализация",
  "Доставка по всей России",
];
export type PageSettings = Partial<typeof defaultContacts & { tags: string[] }>;
type PageContent = {
  slug: string;
  body: string;
  settings?: PageSettings | null;
};

export function resolvePageSettings(page: PageContent) {
  const result = {
    ...defaultContacts,
    tags: [] as string[],
    body_html: page.body,
  };
  if (page.settings)
    return {
      address: "",
      phone: "",
      hours: "",
      max_url: "",
      telegram_url: "",
      whatsapp_url: "",
      tags: [] as string[],
      body_html: page.body,
      ...page.settings,
    };

  // Extract the fields used by previously published pages, keeping other prose.
  const nodes = parseDocument(page.body).children;
  const extracted = new Set<(typeof nodes)[number]>();
  if (page.slug === "about") {
    const list = nodes.find((n) => n.type === "tag" && n.name === "ul");
    if (list?.type === "tag") {
      result.tags = list.children
        .filter((n) => n.type === "tag" && n.name === "li")
        .map((n) => DomUtils.innerText(n).trim())
        .filter(Boolean);
      extracted.add(list);
    }
  } else if (page.slug === "contacts") {
    const fields: Record<string, "address" | "phone" | "hours"> = {
      "адрес склада": "address",
      адрес: "address",
      телефон: "phone",
      "режим работы": "hours",
    };
    nodes.forEach((n, index) => {
      if (n.type !== "tag" || n.name !== "h2") return;
      const field = fields[DomUtils.innerText(n).trim().toLowerCase()];
      const block = nodes
        .slice(index + 1)
        .find((node) => node.type !== "text" || node.data.trim());
      if (!field || block?.type !== "tag" || block.name !== "p") return;
      result[field] = DomUtils.getText(block).trim();
      extracted.add(n);
      extracted.add(block);
    });
  }
  if (extracted.size)
    result.body_html = DomUtils.getOuterHTML(
      nodes.filter((n) => !extracted.has(n)),
      { encodeEntities: "utf8" },
    ).trim();
  return result;
}

export function contactPhones(value: string) {
  return value.split(/\r?\n/);
}
function phoneNumber(line: string) {
  return line.match(/\+?\d[\d ()-]{4,}\d/)?.[0] ?? "";
}
export function phoneLink(line: string) {
  const number = phoneNumber(line).replace(/[^+\d]/g, "");
  return number ? "tel:" + number : "";
}
export function getHeaderPhone(materials: PageContent[]) {
  const contacts = materials.find((m) => m.slug === "contacts");
  const settings = contacts ? resolvePageSettings(contacts) : defaultContacts;
  // Keep empty slots so a secondary number never becomes the public header by accident.
  return phoneNumber(contactPhones(settings.phone)[0]);
}
