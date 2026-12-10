import { createRoot, hydrateRoot } from "react-dom/client";
import { Information } from "./information";
import type { PublishedMaterial } from "./page-data";
import "./style.css";
import "./site.css";

const root = document.getElementById("root")!;
const data = document.getElementById("page-data");
if (data) {
  const props = JSON.parse(data.textContent!);
  hydrateRoot(
    root,
    <Information path={props.path} materials={props.materials} />,
  );
} else {
  const path = location.pathname;
  const client = createRoot(root);
  client.render(<Information path={path} />);
  if (
    path === "/about/" ||
    path === "/contacts/" ||
    path.startsWith("/blog/")
  ) {
    // The dev server has no SSG payload. Read the same published snapshot as the build.
    const response = await fetch("/api/products/snapshot").catch(() => null);
    if (response?.ok) {
      const snapshot = await response.json();
      const materials: PublishedMaterial[] = (snapshot.materials ?? []).filter(
        (m: PublishedMaterial) =>
          path === "/blog/"
            ? !["about", "contacts"].includes(m.slug)
            : path === "/" + m.slug + "/" || path === "/blog/" + m.slug + "/",
      );
      client.render(<Information path={path} materials={materials} />);
    }
  }
}
