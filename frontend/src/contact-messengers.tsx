import { defaultContacts } from "./page-settings";
export function ContactMessengers({
  settings = defaultContacts,
}: {
  settings?: typeof defaultContacts;
}) {
  const messengers = [
    ["max", "MAX", settings.max_url],
    ["whatsapp", "WhatsApp", settings.whatsapp_url],
    ["telegram", "Telegram", settings.telegram_url],
  ].filter(([, , href]) => /^https:\/\//i.test(href));
  if (!messengers.length) return null;
  return (
    <section className="contact-messengers" aria-labelledby="messengers-title">
      <h2 id="messengers-title">Написать нам</h2>
      <div className="messenger-buttons">
        {messengers.map(([id, label, href]) => (
          <a
            key={id}
            className={`messenger messenger-${id}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Написать в ${label}`}
          >
            <img
              src={`/branding/messengers/${id}.svg`}
              alt=""
              width="26"
              height="26"
            />
            <span>{label}</span>
          </a>
        ))}
      </div>
    </section>
  );
}
