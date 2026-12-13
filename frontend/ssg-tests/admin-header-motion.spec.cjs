const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

test("header icons move on hover only when motion is enabled", async ({
  page,
}) => {
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  await page.route("**/api/admin/**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/session")
        ? { username: "employee", role: "viewer", unread: true }
        : { items: [], total: 0 },
    }),
  );
  await page.goto("/administrator");
  const header = page.locator(".admin-header-actions");
  const gear = header.locator(".lucide-settings");
  const bell = header.locator(".admin-bell svg");
  const logout = header.getByRole("button", { name: "Выйти" });
  const theme = header.locator(".theme-toggle");
  const star = theme.locator(".theme-star");
  await gear.hover();
  await expect(gear).not.toHaveCSS("transform", "none");
  await bell.hover();
  await expect(bell).toHaveCSS("animation-name", "admin-ring");
  await expect(header.locator(".admin-bell span")).toHaveCSS(
    "transform",
    "none",
  );
  await logout.hover();
  await expect(logout.locator("line")).toHaveCSS(
    "animation-name",
    "admin-exit-arrow",
  );
  await expect(logout.locator("polyline")).toHaveCSS(
    "animation-name",
    "admin-exit-arrow",
  );
  await expect(logout.locator("path")).toHaveCSS("animation-name", "none");
  await theme.hover();
  await expect(star).toHaveCSS("opacity", "1");
  await expect(theme.locator(".theme-moon")).not.toHaveCSS("transform", "none");
  await theme.click();
  const rays = theme.locator(".theme-rays");
  await expect(rays).toHaveCSS("animation-name", "admin-sunrise");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(rays).toHaveCSS("animation-name", "none");
  await theme.click();
  await expect(star).toHaveCSS("opacity", "0");
  await gear.hover();
  await expect(gear).toHaveCSS("transform", "none");
  await bell.hover();
  await expect(bell).toHaveCSS("animation-name", "none");
  await logout.hover();
  await expect(logout.locator("line")).toHaveCSS("animation-name", "none");
});
