// Vercel's Stripe emulator (D64) for runs that start their own app: the e2e specs (playwright.config.ts) and `verify`
// (scripts/verify/stack.ts). Every order is paid through Stripe Checkout, and every book page reads its prices, so the
// app needs a Stripe to talk to; locally that's this emulator. mise.toml gives `mise run` tasks the same defaults.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "../../..");

/** The emulator's port for an app on `appPort`: 4010 beside :3000, as `mise run dev:stripe` and the orb service use. */
export const emulatorPort = (appPort: number) => appPort + 1010;

/** The app's Stripe settings for an emulator on `port`. The key and secret are the emulator's (fixtures/stripe). */
export const emulatorEnv = (port: number) => ({
  STRIPE_API_URL: `http://localhost:${port}`,
  STRIPE_SECRET_KEY: "sk_test_emulator",
  STRIPE_WEBHOOK_SECRET: "whsec_emulator",
  STRIPE_PRICE_PAPERBACK: "price_book",
  STRIPE_PRICE_HARDCOVER: "price_book_hardcover",
});

/** The command that starts an emulator on `port` whose webhook reaches the app on `appOrigin`. */
export const emulatorCommand = (port: number, appOrigin: string) => {
  const seed = join(tmpdir(), `lifestory-stripe-${port}.yaml`);
  writeFileSync(
    seed,
    readFileSync(join(root, "fixtures/stripe/emulator.yaml"), "utf8").replace(
      "http://localhost:3000/api/stripe/webhook",
      `${appOrigin}/api/stripe/webhook`,
    ),
  );
  return `pnpm exec emulate start --service stripe --port ${port} --seed ${seed}`;
};

/**
 * Stripe settings in .env, which mise loads over what a run passes: with them the app would pay somewhere other than
 * the emulator the run started (Stripe's test mode, with a real key).
 */
export const envFileStripeKeys = () => {
  const path = join(root, ".env");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => line.match(/^\s*(STRIPE_[A-Z_]+)\s*=/)?.[1] ?? [])
    .filter((key) => key !== "STRIPE_LIVE");
};
