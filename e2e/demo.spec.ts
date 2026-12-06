/**
 * The clickable demo (apps/demo), end to end in a real browser, exactly as the
 * team will use it: two phones on one page, the stand-in server, the test
 * payment page, and the gate's signal switched off and on.
 */
import { test, expect, chromium, type FrameLocator, type Page } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXEC = process.env.PW_CHROMIUM_PATH;
const SHOTS = process.env.E2E_SCREENSHOTS;
let preview: ChildProcess | null = null;

async function waitFor(check: () => boolean, what: string, ms = 30_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (check()) return; await new Promise((r) => setTimeout(r, 200)); }
  throw new Error(`Timed out waiting for ${what}`);
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
/** The newest code in the page's text-message inbox. */
async function code(page: Page): Promise<string> {
  const c = page.locator("#sms .code").first();
  await expect(c).toBeVisible();
  return (await c.textContent())!.trim();
}
async function signInDriver(page: Page, d: FrameLocator, mobile: string) {
  await d.getByLabel("Mobile number").fill(mobile);
  const before = await page.locator("#sms li").count();
  await d.getByRole("button", { name: "Send code" }).click();
  await expect(page.locator("#sms li")).toHaveCount(before + 1);
  await d.getByLabel("Code").fill(await code(page));
  await d.getByRole("button", { name: "Continue" }).click();
}

test.beforeAll(async () => {
  execFileSync("pnpm", ["-s", "--filter", "@availo/demo-page", "build"], { cwd: ROOT, stdio: "ignore" });
  preview = spawn("pnpm", ["exec", "vite", "preview", "--port", "4180", "--strictPort"], { cwd: path.join(ROOT, "apps", "demo") });
  let out = "";
  preview.stdout!.on("data", (b) => (out += String(b)));
  await waitFor(() => out.includes("4180"), "the demo page");
});

test.afterAll(() => { preview?.kill("SIGTERM"); });

test("the demo: choose a location, pay at checkout, scan offline with zone direction, sync, book from a wallet elsewhere, and the console", async () => {
  const browser = await chromium.launch(EXEC ? { executablePath: EXEC } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  // The demo's SCIAN is open Monday to Saturday, so run it on a weekday morning whatever today is.
  const weekday = new Date();
  while ([0, 6].includes(weekday.getUTCDay())) weekday.setUTCDate(weekday.getUTCDate() + 1);
  await page.clock.install({ time: new Date(`${weekday.toISOString().slice(0, 10)}T09:00:00Z`) });
  await page.goto("http://localhost:4180/");
  const d = page.frameLocator("#driver");
  const g = page.frameLocator("#gate");
  const c = page.frameLocator("#console");
  await expect(d.getByRole("heading", { name: "Where are you parking?" })).toBeVisible();
  await shot(page, "demo-1-start");

  // Driver: Adaeze chooses SCIAN first (US-137), signs in, and pays at checkout there.
  await d.getByRole("listitem").filter({ hasText: "SCIAN National Secretariat" }).click();
  await signInDriver(page, d, "8030000001");
  await expect(d.getByText(/Adaeze/)).toBeVisible();
  await d.getByRole("link", { name: "Reserve here" }).click();
  await d.getByRole("button", { name: /^Continue to pay · ₦/ }).click();
  await expect(d.getByText("We're holding your space")).toBeVisible();
  await d.getByRole("link", { name: /^Pay ₦/ }).click();
  await expect(d.getByText("TEST PAYMENT PAGE")).toBeVisible();
  await d.getByRole("button", { name: /^Pay ₦/ }).click();
  await expect(d.getByRole("heading", { name: "Your pass" })).toBeVisible({ timeout: 20_000 });
  await expect(d.getByText("Park in one of these zones")).toBeVisible();

  // Gate (enrolled to SCIAN): enrol, sign in, then verify with no signal and see the zone (US-138).
  await g.getByLabel("Enrolment code").fill("DEMO1-GATE1");
  await g.getByRole("button", { name: "Enrol phone" }).click();
  await g.getByLabel("Username").fill("bola.gate");
  await g.getByLabel("Password").fill("gate-demo-password");
  await g.getByRole("button", { name: "Sign in" }).click();
  await expect(g.getByText("Open-field private property", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Gate signal: on" }).click();
  await expect(g.getByText(/^Offline/)).toBeVisible();
  await g.getByRole("button", { name: "Scan pass" }).click();
  await g.getByRole("button", { name: "Scan the driver's phone" }).click();
  await expect(g.getByText("VALID", { exact: true })).toBeVisible();
  await expect(g.getByText("Direct to one of")).toBeVisible();
  await g.getByRole("button", { name: "Record entry" }).click();
  await expect(g.getByText("1 record waiting to send")).toBeVisible();
  await page.getByRole("button", { name: "Gate signal: off" }).click();
  await expect(g.getByText(/records? waiting to send/)).toHaveCount(0, { timeout: 45_000 });

  // Free BP check at the gate, sent to Adaeze's app because she asked for it.
  await g.getByRole("button", { name: "Free BP check" }).click();
  await g.getByLabel("Top number").fill("138");
  await g.getByLabel("Bottom number").fill("88");
  await g.getByRole("button", { name: "Show result" }).click();
  await expect(g.getByText("Above the healthy range")).toBeVisible();
  await g.getByLabel("Their mobile number (optional)").fill("8030000001");
  await shot(page, "demo-bp-gate");
  await g.getByRole("button", { name: "Save and send to their app" }).click();
  await expect(g.getByText(/Reading saved/)).toBeVisible();
  await g.getByRole("button", { name: "Back to the gate" }).click();
  await expect(g.getByText(/records? waiting to send/)).toHaveCount(0, { timeout: 45_000 });

  // Driver: the same account books from her staff wallet at UNILAG.
  await d.getByRole("link", { name: "Close pass" }).click();
  await d.getByRole("link", { name: "Change" }).click();
  await d.getByRole("listitem").filter({ hasText: "UNILAG Pilot Lot" }).click();
  await expect(d.getByText("Wallet", { exact: true }).first()).toBeVisible();
  await d.getByRole("link", { name: "Reserve here" }).click();
  await d.getByRole("button", { name: /^Reserve · ₦/ }).click();
  await expect(d.getByRole("heading", { name: "Your pass" })).toBeVisible();

  // A signed-in driver opening the app afresh lands on Home, not a blank screen (router regression).
  await page.reload();
  await expect(page.frameLocator("#driver").getByRole("link", { name: "Reserve here" })).toBeVisible();
  await d.getByRole("link", { name: /blood pressure reading is ready/ }).click();
  await expect(d.getByText("138/88")).toBeVisible();
  await shot(page, "demo-bp-driver");
  await d.getByRole("button", { name: "Keep it" }).click();
  await expect(d.getByRole("heading", { name: "Your readings" })).toBeVisible();
  await expect(d.getByText("Above the healthy range · ", { exact: false })).toBeVisible();

  // Console: sign in and see the three locations (US-139).
  await c.getByLabel("Username").fill("admin");
  await c.getByLabel("Password").fill("availo-dev-password");
  await c.getByRole("button", { name: "Continue" }).click();
  await expect(c.getByRole("heading", { name: "Locations" })).toBeVisible();
  await expect(c.getByText("Hotel partner car park")).toBeVisible();
  await shot(page, "demo-2-console");

  // Reset clears every app.
  await page.getByRole("button", { name: "Reset demo" }).click();
  await page.getByRole("button", { name: "Reset? Tap again" }).click();
  await expect(d.getByRole("heading", { name: "Where are you parking?" })).toBeVisible();
  await expect(g.getByLabel("Enrolment code")).toBeVisible();
  await browser.close();
});
