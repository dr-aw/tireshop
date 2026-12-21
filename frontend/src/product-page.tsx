import { QuantityControl } from "./quantity-control";
import { ShoppingCart } from "lucide-react";
import { MaterialHTML } from "./material-html";
import {
  ProductPhotos,
  SpecLabel,
  ProductHighlights,
  publicSpecifications,
  publicDetailValue,
  similarProducts,
  type CatalogDetails,
} from "./catalog-details";
type Product = {
  id: string;
  name: string;
  unit_price_rub: number;
  available: boolean;
  stock?: number;
  unit_label?: string;
  details?: CatalogDetails;
  images?: { url: string }[];
};

export function ProductPage({
  product,
  quantity,
  remaining,
  inCart,
  cartHref,
  setQuantity,
  add,
  locked,
  fallback,
}: {
  product: Product;
  quantity: number;
  remaining: number;
  inCart: number;
  cartHref: string;
  setQuantity: (n: number) => void;
  add: () => void;
  locked: boolean;
  fallback: React.ReactNode;
}) {
  const p = product;
  const details = p.details;
  const specs = details ? publicSpecifications(details) : [];
  const description = details?.description?.trim();
  const battery = details?.kind === "battery";
  const similar = (
    <a className="similar-products" href={similarProducts(details)}>
      Подобрать похожие
    </a>
  );
  return (
    <section className="product-page">
      <nav className="breadcrumbs">
        <a href="/">Каталог</a>
        <span>/</span>
        {p.details?.sku || p.name}
      </nav>
      <div className="product-page-grid">
        <div className="product-page-gallery">
          <ProductPhotos
            key={p.id}
            images={p.images}
            name={p.name}
            fallback={fallback}
          />
        </div>
        <div className="product-page-info">
          <p className="eyebrow">
            {battery
              ? "АККУМУЛЯТОРЫ"
              : details?.kind === "wheel"
                ? "ГРУЗОВЫЕ ДИСКИ"
                : "ГРУЗОВЫЕ ШИНЫ"}
          </p>
          <h1>{p.name}</h1>
          {details?.sku && <p className="muted">Артикул: {details.sku}</p>}
          <ProductHighlights details={details} />
          <p className="product-page-price">
            {new Intl.NumberFormat("ru-RU").format(p.unit_price_rub)} ₽{" "}
            <small>/ {p.unit_label || "шт."}</small>
          </p>
          {p.available && p.stock === 0 ? (
            <>
              <p>Продано</p>
              <div className="product-page-actions">{similar}</div>
            </>
          ) : (
            <>
              <p className={p.available && p.stock ? "stock" : undefined}>
                {p.available
                  ? `В наличии: ${p.stock ?? "уточняйте"} ${p.unit_label || "шт."}`
                  : "Товар снят с продажи"}
              </p>
              {inCart > 0 && (
                <p className="muted">
                  <a href={cartHref}>В корзине: {inCart}</a>.{" "}
                  {remaining ? (
                    <>Можно добавить ещё: {remaining}.</>
                  ) : (
                    "Весь остаток уже в корзине."
                  )}
                </p>
              )}
              <div className="product-page-actions">
                <QuantityControl
                  label={`Количество: ${p.name}`}
                  max={remaining}
                  value={quantity}
                  disabled={locked || !remaining}
                  onChange={setQuantity}
                />
                <button
                  className="add-button"
                  disabled={locked || !remaining}
                  onClick={add}
                >
                  <ShoppingCart size={18} aria-hidden="true" /> В корзину
                </button>
              </div>
              <p className="muted">
                Оплата на сайте не требуется. После заявки мы позвоним и
                согласуем доставку или самовывоз.
              </p>
              {battery && <div className="product-page-actions">{similar}</div>}
            </>
          )}
        </div>
      </div>

      {(specs.length > 0 || description) && (
        <div className="product-page-specifications">
          {details && specs.length > 0 && (
            <>
              <h2>Характеристики</h2>
              <table
                className="product-specification-table"
                aria-label="Характеристики товара"
              >
                <tbody>
                  {specs.map(([key, label]) => (
                    <tr key={key}>
                      <th scope="row">
                        <SpecLabel field={key}>{label}</SpecLabel>
                      </th>
                      <td>{publicDetailValue(details, key)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {description && (
            <section className="product-description">
              <h2>Описание товара</h2>
              <MaterialHTML value={description} />
            </section>
          )}
        </div>
      )}
    </section>
  );
}
