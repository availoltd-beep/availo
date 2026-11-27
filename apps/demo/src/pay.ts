/**
 * The demo's stand-in for Paystack's hosted checkout. It opens inside the driver
 * phone, tells the demo page what the driver did, and sends the browser back to
 * the app — which then asks the server to verify, as with the real provider.
 */
interface Provider {
  providerPage(ref: string): { reference: string; amountKobo: number; email: string; callbackUrl: string; status: string } | null;
  providerOutcome(ref: string, outcome: "success" | "failed", channel: string): void;
}

const host = (window.parent as unknown as { __availoDemo?: Provider }).__availoDemo;
const ref = new URLSearchParams(location.search).get("ref") ?? "";
const page = host?.providerPage(ref) ?? null;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

if (!page) {
  $("main").textContent = "This payment isn't open any more. Go back to the app.";
} else {
  const naira = `₦${(page.amountKobo / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 })}`;
  $("amount").textContent = naira;
  $("ref").textContent = `Reference ${page.reference}`;
  $("email").textContent = page.email;
  $("pay").textContent = `Pay ${naira}`;
  const back = () => {
    const u = new URL(page.callbackUrl);
    u.searchParams.set("trxref", page.reference);
    u.searchParams.set("reference", page.reference);
    location.replace(u.href);
  };
  $<HTMLFormElement>("form").addEventListener("submit", (e) => {
    e.preventDefault();
    host!.providerOutcome(ref, "success", $<HTMLSelectElement>("channel").value);
    back();
  });
  $("fail").addEventListener("click", () => { host!.providerOutcome(ref, "failed", $<HTMLSelectElement>("channel").value); back(); });
  $("cancel").addEventListener("click", back);
}
