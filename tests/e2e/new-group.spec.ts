import { expect, test, type Page } from "@playwright/test";
import { deleteTestGames } from "./helpers/convex-cleanup";
import { loadSeededSnapshot, seedReadyPassAndPlayGame } from "./helpers/seed-game";

const ids: string[] = [];
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.addInitScript(() => localStorage.setItem("fish-bowl-ignore-analytics", "true"));
});
test.afterEach(async () => {
  await deleteTestGames(ids);
  ids.length = 0;
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function expectEmptyRoom(page: Page, previous: string) {
  await page.waitForURL(url => url.pathname.startsWith("/game/") && !url.pathname.endsWith(previous));
  const id = new URL(page.url()).pathname.split("/game/")[1];
  ids.push(id);
  await expect(button(page, "Quick game")).toBeInViewport();
  const fresh = await loadSeededSnapshot(id);
  expect(fresh.game.phase).toBe("setup");
  expect(fresh.game.code).not.toBe((await loadSeededSnapshot(previous)).game.code);
  expect(fresh.players).toHaveLength(1);
  expect(fresh.players[0].is_host).toBe(true);
  expect(fresh.prompts).toHaveLength(0);
  expect(fresh.teams.every(team => team.score === 0)).toBe(true);
  await expect(page.locator(".code")).toHaveText(fresh.game.code);
  return id;
}

test("host can change groups from a deep lobby without taking any other player along", async ({ page, browser }) => {
  await page.goto("/");
  await button(page, "Create Game").click();
  await button(page, "Custom game").click();
  const id = page.url().split("/game/")[1];
  ids.push(id);
  await button(page, "Go to Teams").click();
  await page.getByLabel("Teams", { exact: true }).fill("8");
  await button(page, "Next").click();
  await button(page, "Create lobby").click();
  await expect(page.getByAltText("QR code for joining this game")).toBeInViewport();
  await expect(button(page, "Start game")).toBeInViewport();
  const guest = await browser.newPage();
  try {
    await guest.addInitScript(() => localStorage.setItem("fish-bowl-ignore-analytics", "true"));
    await guest.goto(page.url());
    await guest.getByLabel("Your name").fill("Robin");
    await button(guest, "Join").click();
    await expect(button(guest, "Continue")).toBeVisible();
    await expect(button(guest, "New group")).toHaveCount(0);
    await expect(page.getByText("Robin", { exact: true })).toBeVisible();
    await page.getByLabel("Prompts", { exact: true }).fill("Red sky\nLemon tree\nGolden hour");
    await button(page, "Submit 3 prompts").click();
    await expect(page.locator("#start-status")).toContainText("Robin");
    await expect(page.locator(".ready-toast")).not.toContainText("Waiting for the host");
    await button(page, "New group").click();
    await expect(page.getByRole("alertdialog")).toContainText("keeps its players");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await button(page, "New group").click();
    await button(page, "Create new room").click();
    await expectEmptyRoom(page, id);
    const previous = await loadSeededSnapshot(id);
    expect(previous.players.map(player => player.name)).toContain("Robin");
    expect(previous.prompts).toHaveLength(3);
    await expect(button(guest, "Continue")).toBeVisible();
    await page.goBack();
    await expect(button(page, "Edit setup")).toBeVisible();
    await expect(page.getByText("Robin", { exact: true })).toBeVisible();
  } finally { await guest.close(); }
});

test("turn transitions reveal the timer and a failed room switch can retry without losing scores", async ({ page }) => {
  const seed = await seedReadyPassAndPlayGame({ promptCount: 3 });
  ids.push(seed.gameId);
  await page.addInitScript(({ gameId, sessionToken }) => localStorage.setItem(`fish-bowl:${gameId}:session`, sessionToken), seed);
  await page.goto(`/game/${seed.gameId}`);
  await button(page, "Ready!").click();
  await expect(page.locator(".timer")).toBeInViewport();
  await expect(button(page, "Pause")).toBeInViewport();
  await button(page, "Correct").click();
  await button(page, "Pause").click();
  await expect(page.getByText("Game paused")).toBeInViewport();
  await button(page, "New group").click();
  await button(page, "Cancel").click();
  await expect(button(page, "Resume")).toBeVisible();
  await page.getByText("More host controls").click();
  await button(page, "End game").click();
  await button(page, "End game now").click();
  await expect(button(page, "New group")).toBeInViewport();
  await expect(page.getByText("Same group", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.locator("#recent-room")).toHaveText(`${seed.code} · Final scores`);
  await page.getByRole("link", { name: "View last game" }).click();

  await page.route("**/api/mutation", route => {
    if (route.request().postDataJSON()?.path !== "game:createGame") return route.continue();
    return route.fulfill({ json: { status: "error", errorMessage: "Could not create a room. Retry." } });
  });
  await button(page, "New group").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Could not create a room");
  await page.unroute("**/api/mutation");
  await button(page, "New group").click();
  const id = await expectEmptyRoom(page, seed.gameId);
  const old = await loadSeededSnapshot(seed.gameId);
  expect(old.game.phase).toBe("finished");
  expect(old.teams.reduce((total, team) => total + team.score, 0)).toBe(1);
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.locator("#recent-room")).toContainText("Setup");
  await page.getByRole("link", { name: "Continue my game" }).click();
  await expect(page).toHaveURL(new RegExp(id + "$"));
});

test("a slow saved-room check never shifts Create Game under a tap", async ({ page }) => {
  const seed = await seedReadyPassAndPlayGame({ promptCount: 3 });
  ids.push(seed.gameId);
  await page.addInitScript(({ gameId, sessionToken }) => {
    localStorage.setItem("fish-bowl:last-game", gameId);
    localStorage.setItem(`fish-bowl:${gameId}:session`, sessionToken);
  }, seed);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/query", async route => { await gate; await route.continue(); });
  const create = button(page, "Create Game");
  let before;
  try {
    await page.goto("/");
    await expect(create).toBeEnabled();
    await page.evaluate(() => document.fonts.ready);
    before = await create.boundingBox();
  } finally { release(); }
  await expect(page.locator("#recent-room")).toContainText(seed.code);
  expect(await create.boundingBox()).toEqual(before);
  await create.click();
  await expectEmptyRoom(page, seed.gameId);
  expect((await loadSeededSnapshot(seed.gameId)).game.phase).toBe("ready");
});

test("joining needs exactly five characters and starting alone requires a decision", async ({ page }) => {
  await page.goto("/");
  await button(page, "Join Game").click();
  const code = page.getByLabel("Join code", { exact: true });
  for (const invalid of ["ABCD", "ABCDEF"]) {
    await code.fill(invalid);
    await expect(button(page, "Join Game")).toBeDisabled();
  }
  await code.fill("ab-c23");
  await expect(code).toHaveValue("ABC23");
  await expect(button(page, "Join Game")).toBeEnabled();
  await button(page, "Back").click();
  await button(page, "Create Game").click();
  await button(page, "Custom game").click();
  const id = page.url().split("/game/")[1];
  ids.push(id);
  await button(page, "Go to Review").click();
  await button(page, "Create lobby").click();
  await page.getByLabel("Prompts", { exact: true }).fill("First\nSecond\nThird");
  await button(page, "Submit 3 prompts").click();
  await button(page, "Start game").click();
  await expect(page.getByRole("alertdialog")).toContainText("Only you have joined");
  await button(page, "Cancel").click();
  expect((await loadSeededSnapshot(id)).game.phase).toBe("lobby");
  await expect(page.getByAltText("QR code for joining this game")).toBeVisible();
});
