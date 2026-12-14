import {
  LayoutGrid,
  MapPin,
  Newspaper,
  Phone,
  ShoppingCart,
  Users,
} from "lucide-react";
import { getHeaderPhone, phoneLink } from "./page-settings";
import { BrandLogo } from "./brand-logo";
import { useEffect, useState } from "react";
import { ThemeToggle } from "./theme-toggle";
export function SiteHeader({
  path,
  headerPhone = getHeaderPhone([]),
  count = 0,
  cartHref = "/cart/",
}: {
  path: string;
  headerPhone?: string;
  count?: number;
  cartHref?: string;
}) {
  const items = [
    ["/", "Каталог", LayoutGrid],
    ["/about/", "О нас", Users],
    ["/blog/", "Блог", Newspaper],
    ["/contacts/", "Контакты", Phone],
    ["/cart/", "Корзина", ShoppingCart],
  ] as const;
  const active =
    path.startsWith("/products/") || path.startsWith("/catalog/")
      ? "/"
      : path.startsWith("/blog/")
        ? "/blog/"
        : path;
  return (
    <header className="site-header">
      <div className="wrap header-inner">
        <BrandLogo />
        <nav className="site-navigation" aria-label="Главное меню">
          {items.map(([href, label, Icon]) => (
            <a
              key={href}
              href={href === "/cart/" ? cartHref : href}
              aria-current={active === href ? "page" : undefined}
              className={
                href === "/cart/"
                  ? "cart-link" + (count ? " cart-filled" : "")
                  : undefined
              }
            >
              <Icon className="nav-icon" size={20} aria-hidden="true" />
              <span>{label}</span>
              {href === "/cart/" && (
                <b key={count} className={count ? "cart-added" : ""}>
                  {count}
                </b>
              )}
            </a>
          ))}
        </nav>
        <div className="shop-contacts">
          <a className="shop-location" href="/contacts/">
            <MapPin size={17} aria-hidden="true" />
            Иркутск
          </a>
          {headerPhone && (
            <a className="shop-phone" href={phoneLink(headerPhone)}>
              <Phone size={17} aria-hidden="true" />
              <span>{headerPhone}</span>
            </a>
          )}
        </div>
        <ThemeToggle />
      </div>
    </header>
  );
}
export function useCartCount() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const read = () => {
      try {
        const a = JSON.parse(localStorage.getItem("tireshop.cart.v1") || "[]");
        setCount(
          Array.isArray(a)
            ? a.reduce(
                (n: number, x: { quantity: number }) =>
                  n +
                  (Number.isSafeInteger(x.quantity) && x.quantity > 0
                    ? x.quantity
                    : 0),
                0,
              )
            : 0,
        );
      } catch {
        setCount(0);
      }
    };
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, []);
  return count;
}
export function SiteFooter() {
  return (
    <footer>
      <div className="wrap footer-inner">
        <BrandLogo />
        <span>Самовывоз в Иркутске · Доставка по России</span>
        <a href="/contacts/">Связаться с нами →</a>
      </div>
    </footer>
  );
}
