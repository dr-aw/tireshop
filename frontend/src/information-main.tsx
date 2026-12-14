import { createRoot, hydrateRoot } from "react-dom/client";
import { Information } from "./information";
import { getHeaderPhone } from "./page-settings";
import { developmentMaterials } from "./page-data";
import "./style.css";
import "./site.css";

const root = document.getElementById("root")!;
const data = document.getElementById("page-data");
if (data) {
  const props = JSON.parse(data.textContent!);
  hydrateRoot(
    root,
    <Information
      path={props.path}
      headerPhone={props.headerPhone}
      materials={props.materials}
    />,
  );
} else {
  const path = location.pathname;
  const client = createRoot(root);
  client.render(<Information path={path} />);
  const snapshot = await developmentMaterials();
  const materials = snapshot.filter((m) =>
    path === "/blog/"
      ? !["about", "contacts"].includes(m.slug)
      : path === "/" + m.slug + "/" || path === "/blog/" + m.slug + "/",
  );
  client.render(
    <Information
      path={path}
      headerPhone={getHeaderPhone(snapshot)}
      materials={materials}
    />,
  );
}
