import { session } from "./api.js";
import { navigate, usePath } from "./router.js";
import { Account } from "./screens/Account.js";
import { Health } from "./screens/Health.js";
import { Bookings } from "./screens/Bookings.js";
import { Code } from "./screens/Code.js";
import { Details } from "./screens/Details.js";
import { Home } from "./screens/Home.js";
import { Pass } from "./screens/Pass.js";
import { Reserve } from "./screens/Reserve.js";
import { SignUp } from "./screens/SignUp.js";
import { Wallet } from "./screens/Wallet.js";
import { Locations } from "./screens/Locations.js";
import { local } from "./local.js";
import { Checkout } from "./screens/Checkout.js";
import { Payments } from "./screens/Payments.js";
import { TopUp, TopUpReturn } from "./screens/TopUp.js";

export function App() {
  const path = usePath();
  const signedIn = session.signedIn;
  // US-137: the driver chooses a location first; sign-in comes after it.
  const open = new Set(["/", "/locations", "/signin", "/code", "/details"]);
  const chosen = local.chosenId();
  if (!signedIn && !open.has(path)) { queueMicrotask(() => navigate("/", true)); return null; }
  if (!signedIn && path === "/signin" && !chosen) { queueMicrotask(() => navigate("/", true)); return null; }
  if (signedIn && (path === "/" || path === "/signin")) { queueMicrotask(() => navigate(chosen ? "/home" : "/locations", true)); return null; }
  if (signedIn && path === "/home" && !chosen) { queueMicrotask(() => navigate("/locations", true)); return null; }

  const pass = /^\/pass\/([0-9a-f-]{36})$/.exec(path);
  if (pass) return <Pass key={pass[1]} reservationId={pass[1]!} />;
  const uuid = /^[0-9a-f-]{36}$/;
  const checkout = /^\/checkout\/([0-9a-f-]{36})$/.exec(path);
  if (checkout) return <Checkout key={checkout[1]} holdId={checkout[1]!} />;
  const q = new URLSearchParams(location.search);
  if (path === "/checkout/return" && uuid.test(q.get("hold") ?? "")) return <Checkout key={`r-${q.get("hold")}`} holdId={q.get("hold")!} returning />;
  if (path === "/wallet/return" && uuid.test(q.get("payment") ?? "")) return <TopUpReturn paymentId={q.get("payment")!} />;
  switch (path) {
    case "/": return <Locations />;
    case "/locations": return <Locations changing={signedIn} />;
    case "/signin": return <SignUp />;
    case "/code": return <Code />;
    case "/details": return <Details />;
    case "/home": return <Home />;
    case "/reserve": return <Reserve />;
    case "/bookings": return <Bookings />;
    case "/wallet": return <Wallet />;
    case "/wallet/top-up": return <TopUp />;
    case "/payments": return <Payments />;
    case "/account": return <Account />;
    case "/health": return <Health />;
    default: queueMicrotask(() => navigate(signedIn ? "/home" : "/", true)); return null;
  }
}
