import { MapPin, Clock, Phone } from "lucide-react";
import { Fragment } from "react";
import { DomUtils, parseDocument } from "htmlparser2";
import { ContactMap } from "./contact-map";
import { ContactMessengers } from "./contact-messengers";
import { MaterialHTML } from "./material-html";
import {
  defaultContacts,
  defaultTags,
  resolvePageSettings,
} from "./page-settings";
import type { PublishedMaterial } from "./page-data";

export const defaultPages = {
  about: {
    slug: "about",
    title: "Более 20 лет на рынке. Шины и диски из Японии.",
    settings: { tags: defaultTags },
    body: [
      "<p>Специализируемся на продаже б/у шин и дисков, прямые поставки из Японии.</p>",
      "<p>Мы сознательно сконцентрировались на одном направлении — японских грузовиках и спецтехнике. Благодаря этому накопили глубокую экспертизу и постоянно поддерживаем в наличии все основные размеры шин и дисков, которые выпускались с 1990-х годов и продолжают производиться сегодня.</p>",
      "<p>Это позволяет быстро закрывать потребности как владельцев техники 90-х–2000-х годов, так и более современных машин.</p>",
      "<p>Находимся в Иркутске. Работаем с транспортными компаниями и организуем доставку по всей России — от Калининграда до Владивостока. Клиенты получают качественный товар по выгодным ценам без лишних посредников.</p>",
      "<blockquote>Прямые поставки из Японии, многолетний опыт и узкая специализация — то, что позволяет нам предлагать оптимальное соотношение цены и качества.</blockquote>",
    ].join(""),
  },
  contacts: {
    slug: "contacts",
    title: "Контакты",
    body: "",
    settings: defaultContacts,
  },
};

function phoneLink(line: string) {
  const match = line.match(/\+?\d[\d ()-]{4,}\d/);
  if (!match) return "";
  const number = match[0].replace(/[^+\d]/g, "");
  return "tel:" + number;
}

export function CompanyPage({ material }: { material: PublishedMaterial }) {
  const settings = resolvePageSettings(material);
  if (material.slug === "about") {
    const nodes = parseDocument(settings.body_html.trim()).children;
    const first = nodes[0];
    const lead =
      first?.type === "tag" && first.name === "p" ? nodes.shift() : undefined;
    return (
      <>
        <p className="eyebrow">О КОМПАНИИ</p>
        <h1>{material.title}</h1>
        {lead && (
          <div className="information-lead">
            <MaterialHTML
              value={DomUtils.getOuterHTML(lead, { encodeEntities: "utf8" })}
            />
          </div>
        )}
        {settings.tags.length > 0 && (
          <ul className="benefits">
            {settings.tags.map((tag, i) => (
              <li key={i}>{tag}</li>
            ))}
          </ul>
        )}
        <MaterialHTML
          value={DomUtils.getOuterHTML(nodes, { encodeEntities: "utf8" })}
        />
        <a className="info-action" href="/contacts/">
          Связаться с нами →
        </a>
      </>
    );
  }
  const phones = settings.phone.split(/\r?\n/).filter((line) => line.trim());
  const call = phones.map(phoneLink).find(Boolean);
  return (
    <>
      <p className="eyebrow">МЫ НА СВЯЗИ</p>
      <h1>{material.title}</h1>
      {settings.body_html && <MaterialHTML value={settings.body_html} />}
      <div className="contact-grid">
        {settings.address && (
          <section className="contact-card contact-address">
            <span className="contact-icon" aria-hidden="true">
              <MapPin size={22} />
            </span>
            <div>
              <h2>Адрес склада</h2>
              <p>{settings.address}</p>
            </div>
            {settings.address.replace(/\s/g, "") ===
            defaultContacts.address.replace(/\s/g, "") ? (
              <ContactMap />
            ) : (
              <a
                href={
                  "https://yandex.ru/maps/?text=" +
                  encodeURIComponent(settings.address)
                }
              >
                Открыть на карте
              </a>
            )}
          </section>
        )}
        {phones.length > 0 && (
          <section className="contact-card">
            <span className="contact-icon" aria-hidden="true">
              <Phone size={22} />
            </span>
            <div>
              <h2>Телефон</h2>
              <p>
                {phones.map((line, i) => (
                  <Fragment key={i}>
                    {i > 0 && <br />}
                    {phoneLink(line) ? (
                      <a href={phoneLink(line)}>{line}</a>
                    ) : (
                      line
                    )}
                  </Fragment>
                ))}
              </p>
            </div>
          </section>
        )}
        {settings.hours && (
          <section className="contact-card">
            <span className="contact-icon" aria-hidden="true">
              <Clock size={22} />
            </span>
            <div>
              <h2>Режим работы</h2>
              <p>{settings.hours}</p>
            </div>
          </section>
        )}
      </div>
      <ContactMessengers settings={settings} />
      {call && (
        <a className="info-action contact-call" href={call}>
          Позвонить нам
        </a>
      )}
    </>
  );
}
