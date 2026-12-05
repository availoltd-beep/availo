/** Configuration read once from the environment. Secrets never have code defaults outside development. */
export interface AppConfig {
  readonly env: "development" | "test" | "production";
  readonly databaseUrl: string;
  readonly jwtSecret: Uint8Array;
  readonly otpPepper: string;
  readonly smsProvider: "dev" | "termii";
  /** SMS provider settings (US-001, US-059). Present only for the configured provider. */
  readonly sms: {
    readonly termii: null | {
      readonly apiKey: string;
      readonly senderId: string;
      readonly baseUrl: string;
      readonly channel: "dnd" | "generic";
      /** Signs delivery-report webhooks. Without it, reports are refused (messages still send). */
      readonly secretKey: string | null;
    };
  };
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  readonly registrationTokenTtlSeconds: number;
  /** Ed25519 seed (32 bytes, hex) that signs passes, and the key id carried in the QR. */
  readonly passSigningKey: Uint8Array;
  readonly passKeyId: number;
  /** Master secret from which per-pass rotating-code secrets, the PIN pepper and the PIN encryption key derive. */
  readonly passMasterKey: Uint8Array;
  /** Where the driver app lives, for links in SMS and email. */
  readonly appBaseUrl: string;
  /** The console's address, for password-reset links. Defaults to APP_BASE_URL with "app." replaced by "console.". */
  readonly consoleBaseUrl: string;
  /** Browser origins allowed to call the API: the driver, gate and console apps. */
  readonly corsOrigins: string[];
  /**
   * Test seam for end-to-end runs: the server's clock starts at this instant and
   * runs forward in real time. Refused in production.
   */
  readonly clockStart: Date | null;
  /** Payments (HLR §3.6). Paystack in every environment; in development it points at the local simulator. */
  readonly payments: {
    readonly provider: "paystack";
    readonly paystackSecretKey: string;
    readonly paystackBaseUrl: string;
    /** Paystack requires an email; drivers who gave none are sent to it under this domain. */
    readonly fallbackEmailDomain: string;
    /** Runs the hold-expiry and refund jobs on an interval. Off in tests, which call them directly. */
    readonly runJobs: boolean;
  };
}

export const APP_CONFIG = Symbol("APP_CONFIG");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const mode = (env.NODE_ENV ?? "development") as AppConfig["env"];
  const required = (name: string, devDefault: string): string => {
    const v = env[name];
    if (v) return v;
    if (mode === "production") throw new Error(`${name} must be set in production`);
    return devDefault;
  };
  const smsProvider = (env.SMS_PROVIDER ?? "dev") as AppConfig["smsProvider"];
  if (smsProvider !== "dev" && smsProvider !== "termii") throw new Error(`SMS_PROVIDER must be dev or termii, not ${String(smsProvider)}`);
  if (mode === "production" && smsProvider === "dev") {
    throw new Error("SMS_PROVIDER=dev is not allowed in production");
  }
  return {
    env: mode,
    databaseUrl: required("DATABASE_URL", "postgres://postgres@localhost:5432/availo_dev"),
    jwtSecret: new TextEncoder().encode(required("JWT_SECRET", "dev-only-jwt-secret-change-me-0123456789")),
    otpPepper: required("OTP_PEPPER", "dev-only-otp-pepper"),
    smsProvider,
    sms: { termii: smsProvider === "termii" ? termii(env, mode) : null },
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlSeconds: 30 * 24 * 3600,
    registrationTokenTtlSeconds: 15 * 60,
    passSigningKey: hex32("PASS_SIGNING_KEY", required("PASS_SIGNING_KEY", "11".repeat(32))),
    passKeyId: Number(env.PASS_KEY_ID ?? 1),
    passMasterKey: hex32("PASS_MASTER_KEY", required("PASS_MASTER_KEY", "22".repeat(32))),
    appBaseUrl: required("APP_BASE_URL", "http://localhost:5173"),
    consoleBaseUrl: (env.CONSOLE_BASE_URL?.trim() || required("APP_BASE_URL", "http://localhost:5173").replace("://app.", "://console.").replace("localhost:5173", "localhost:5175")).replace(/\/$/, ""),
    corsOrigins: (env.CORS_ORIGINS ?? (mode === "production" ? "" : "http://localhost:5173,http://localhost:5174,http://localhost:5175,http://localhost:5176,http://localhost:4173,http://localhost:4174,http://localhost:4175,http://localhost:4176"))
      .split(",").map((s) => s.trim()).filter(Boolean),
    clockStart: clockStart(env.AVAILO_CLOCK_START, mode),
    payments: payments(env, mode, required),
  };
}

function payments(env: NodeJS.ProcessEnv, mode: AppConfig["env"], required: (n: string, d: string) => string): AppConfig["payments"] {
  const paystackSecretKey = required("PAYSTACK_SECRET_KEY", "sk_test_availo_simulator");
  const paystackBaseUrl = env.PAYSTACK_BASE_URL ?? (mode === "production" ? "https://api.paystack.co" : "http://localhost:4010");
  if (mode === "production" && !paystackBaseUrl.startsWith("https://")) throw new Error("PAYSTACK_BASE_URL must be https in production");
  if (mode === "production" && paystackSecretKey === "sk_test_availo_simulator") throw new Error("PAYSTACK_SECRET_KEY must be a real key in production");
  return {
    provider: "paystack",
    paystackSecretKey,
    paystackBaseUrl,
    fallbackEmailDomain: required("PAYMENT_FALLBACK_EMAIL_DOMAIN", "drivers.availo.test"),
    runJobs: (env.PAYMENT_JOBS ?? (mode === "test" ? "off" : "on")) === "on",
  };
}

function termii(env: NodeJS.ProcessEnv, mode: AppConfig["env"]): NonNullable<AppConfig["sms"]["termii"]> {
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`${name} must be set when SMS_PROVIDER=termii`);
    return v;
  };
  const senderId = need("TERMII_SENDER_ID");
  if (!/^[A-Za-z0-9 ]{3,11}$/.test(senderId)) throw new Error("TERMII_SENDER_ID must be 3–11 letters, digits or spaces");
  const baseUrl = need("TERMII_BASE_URL");
  if (mode === "production" && !baseUrl.startsWith("https://")) throw new Error("TERMII_BASE_URL must be https in production");
  const channel = (env.TERMII_CHANNEL ?? "dnd") as "dnd" | "generic";
  if (channel !== "dnd" && channel !== "generic") throw new Error("TERMII_CHANNEL must be dnd or generic");
  return { apiKey: need("TERMII_API_KEY"), senderId, baseUrl, channel, secretKey: env.TERMII_SECRET_KEY?.trim() || null };
}

function hex32(name: string, value: string): Uint8Array {
  if (!/^[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${name} must be 32 bytes of hex`);
  return Uint8Array.from(value.match(/../g)!, (x) => parseInt(x, 16));
}

function clockStart(value: string | undefined, mode: AppConfig["env"]): Date | null {
  if (!value) return null;
  if (mode === "production") throw new Error("AVAILO_CLOCK_START is not allowed in production");
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error("AVAILO_CLOCK_START must be an ISO 8601 date-time");
  return d;
}
