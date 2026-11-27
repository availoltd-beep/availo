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

test("the demo: book, scan with the gate offline, sync, and pay at checkout", async () => {
  const browser = await chromium.launch(EXEC ? { executablePath: EXEC } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto("http://localhost:4180/");
  const d = page.frameLocator("#driver");
  const g = page.frameLocator("#gate");

  // Driver: Adaeze books from her wallet and opens the pass.
  await signInDriver(page, d, "8030000001");
  await expect(d.getByText(/Adaeze/)).toBeVisible();
  await d.getByRole("link", { name: "Reserve parking" }).click();
  await d.getByRole("button", { name: /^Reserve · ₦/ }).click();
  await expect(d.getByRole("heading", { name: "Your pass" })).toBeVisible();
  await expect(page.locator("#sms li").first()).toContainText("Gate PIN");

  // Gate: enrol, sign in, passes download.
  await g.getByLabel("Enrolment code").fill("DEMO1-GATE1");
  await g.getByRole("button", { name: "Enrol phone" }).click();
  await g.getByLabel("Your mobile number").fill("8030000099");
  await g.getByRole("button", { name: "Send code" }).click();
  await g.getByLabel("Code").fill(await code(page));
  await g.getByRole("button", { name: "Sign in" }).click();
  await expect(g.locator(".av-stat").filter({ hasText: "Expected today" }).locator("b")).toHaveText("1", { timeout: 15_000 });
  await shot(page, "demo-1-booked");

  // No signal at the gate: scan the driver's phone, admit, record.
  await page.getByRole("button", { name: "Gate signal: on" }).click();
  await expect(g.getByText(/^Offline/)).toBeVisible();
  await g.getByRole("button", { name: "Scan pass" }).click();
  await g.getByRole("button", { name: "Scan the driver's phone" }).click();
  await expect(g.getByText("VALID", { exact: true })).toBeVisible();
  await expect(g.getByText(/Verified offline in/)).toBeVisible();
  await shot(page, "demo-2-valid-offline");
  await g.getByRole("button", { name: "Record entry" }).click();
  await expect(g.getByText("1 record waiting to send")).toBeVisible();
  const events = () => page.evaluate(() => (JSON.parse(localStorage.getItem("av.demo.db") ?? "{}") as { gateEvents?: unknown[] }).gateEvents?.length ?? 0);
  expect(await events()).toBe(0);

  // Signal back: the record syncs, once.
  await page.getByRole("button", { name: "Gate signal: off" }).click();
  await expect(g.getByText(/records? waiting to send/)).toHaveCount(0, { timeout: 45_000 });
  expect(await events()).toBe(1);
  await shot(page, "demo-3-synced");

  // A guest pays at checkout on the test payment page.
  await d.getByRole("link", { name: "Close pass" }).click();
  await d.getByRole("link", { name: "Account" }).click();
  await d.getByRole("button", { name: "Sign out" }).click();
  await signInDriver(page, d, "8030000010");
  await d.getByRole("link", { name: "Reserve parking" }).click();
  await d.getByRole("button", { name: /^Continue to pay · ₦/ }).click();
  await expect(d.getByText("We're holding your space")).toBeVisible();
  await shot(page, "demo-4-hold");
  await d.getByRole("link", { name: /^Pay ₦/ }).click();
  await expect(d.getByText("TEST PAYMENT PAGE")).toBeVisible();
  await d.getByRole("button", { name: /^Pay ₦/ }).click();
  await expect(d.getByRole("heading", { name: "Your pass" })).toBeVisible({ timeout: 20_000 });
  await shot(page, "demo-5-guest-pass");

  // Reset clears everything.
  await page.getByRole("button", { name: "Reset demo" }).click();
  await page.getByRole("button", { name: "Reset? Tap again" }).click();
  await expect(d.getByLabel("Mobile number")).toBeVisible();
  await expect(g.getByLabel("Enrolment code")).toBeVisible();
  await browser.close();
});
