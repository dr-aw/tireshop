const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);
test("a viewer can manage devices, and passive checks never renew the session", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 820 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  let activity = 0,
    checks = 0;
  const session = {
    role: "viewer",
    username: "employee",
    session_id: "current",
    remaining_seconds: 180,
    unread: true,
  };
  const item = {
    device: "Телефон · Android · Chrome",
    ip: "2001:db8::2",
    created_at: "2026-12-10T05:00:00Z",
    last_active_at: "2026-12-10T05:01:00Z",
    expires_at: "2026-12-10T09:01:00Z",
  };
  let sessions = [
    { ...item, id: "current", current: true },
    { ...item, id: "other" },
  ];
  await page.route("**/api/admin/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice(
      "/api/admin/".length,
    );
    if (path === "session") return route.fulfill({ json: session });
    if (path === "session/activity") {
      activity++;
      return route.fulfill({ json: session });
    }
    if (path.endsWith("/ready")) {
      checks++;
      return route.fulfill({ json: { status: "ready" } });
    }
    if (path === "notifications/inbox")
      return route.fulfill({
        json: {
          items: [{ ...item, kind: "login", id: "n1", unread: true }],
          unread: true,
          has_more: false,
        },
      });
    if (path === "notifications/inbox/read") {
      expect(route.request().postDataJSON()).toEqual({ all: true });
      session.unread = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "sessions") return route.fulfill({ json: sessions });
    if (path === "sessions/others/revoke") {
      sessions = sessions.slice(0, 1);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { items: [], created_count: 0 } });
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("/administrator");
  await button("Уведомления, есть непрочитанные").click();
  await expect(page.getByText("Телефон · Android · Chrome")).toBeVisible();
  await button("Отметить все прочитанными").click();
  await expect(button("Отметить все прочитанными")).toHaveCount(0);
  await button("Активные сеансы").click();
  await expect(page.getByText("Текущий сеанс")).toBeVisible();
  const dialog = page.getByRole("dialog");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await button("Завершить все остальные").click();
  await expect(button("Завершить сеанс")).toHaveCount(0);
  await button("Назад").click();
  await expect.poll(() => checks).toBe(3);
  await expect(dialog.getByRole("img", { name: "Доступен" })).toHaveCount(3);
  await page.clock.fastForward(6000);
  await expect.poll(() => checks).toBe(6);
  expect(activity).toBe(1);
  await page.clock.fastForward(180000);
  await expect(page.getByLabel("Логин", { exact: true })).toBeVisible();
  expect(activity).toBe(1);
});
