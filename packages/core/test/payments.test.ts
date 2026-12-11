import { ConfigProvider, Effect, Exit, Layer } from "effect";
import { Stripe } from "stripe";
import { describe, expect, it } from "vitest";

import { LiveTogether, makeStripeCheckout, Payments, PaymentsLayer } from "../src/payments.ts";

const payments = (env: Record<string, string>) =>
  Effect.runPromiseExit(
    Payments.use(Effect.succeed).pipe(
      Effect.provide(PaymentsLayer.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))))),
    ),
  );
const stripeEnv = {
  STRIPE_WEBHOOK_SECRET: "whsec_x",
  STRIPE_PRICE_PAPERBACK: "price_p",
  STRIPE_PRICE_HARDCOVER: "price_h",
};

describe("PaymentsLayer", () => {
  it("is off by default, and refuses a live key unless live charging is enabled", async () => {
    const off = await payments({});
    expect(Exit.isSuccess(off) && off.value.checkout).toBeNull();
    for (const key of ["sk_live_abc", "rk_live_abc"])
      expect(Exit.isFailure(await payments({ PAYMENT_PROVIDER: "stripe", STRIPE_SECRET_KEY: key, ...stripeEnv }))).toBe(
        true,
      );
    const test = await payments({ PAYMENT_PROVIDER: "stripe", STRIPE_SECRET_KEY: "sk_test_abc", ...stripeEnv });
    expect(Exit.isSuccess(test) && test.value.checkout).not.toBeNull();
    const live = { PAYMENT_PROVIDER: "stripe", STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_LIVE: "enabled", ...stripeEnv };
    expect(Exit.isSuccess(await payments(live))).toBe(true);
  });
});

const starts = async (env: Record<string, string>) =>
  Exit.isSuccess(
    await Effect.runPromiseExit(
      Layer.build(LiveTogether.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))))).pipe(
        Effect.scoped,
      ),
    ),
  );

describe("LiveTogether", () => {
  const stripe = { PAYMENT_PROVIDER: "stripe", STRIPE_LIVE: "enabled" };
  const lulu = { PRINT_PROVIDER: "lulu", LULU_ENV: "production" };

  it("refuses exactly one of Stripe and Lulu live, whichever it is", async () => {
    expect(await starts({})).toBe(true);
    expect(await starts({ ...stripe, ...lulu })).toBe(true);
    expect(await starts({ ...stripe, PRINT_PROVIDER: "lulu" })).toBe(false);
    expect(await starts({ ...stripe, PRINT_PROVIDER: "fake", LULU_ENV: "production" })).toBe(false);
    expect(await starts({ ...lulu, PAYMENT_PROVIDER: "stripe" })).toBe(false);
    expect(await starts({ ...lulu, STRIPE_LIVE: "enabled" })).toBe(false);
    // The worker's environment: the flags without Stripe's secrets.
    expect(await starts({ PAYMENT_PROVIDER: "stripe", STRIPE_LIVE: "disabled", PRINT_PROVIDER: "lulu" })).toBe(true);
  });
});

describe("webhookSession", () => {
  const secret = "whsec_test_secret";
  const checkout = makeStripeCheckout({
    secretKey: "sk_test_abc",
    webhookSecret: secret,
    priceIds: { paperback: "price_p", hardcover: "price_h" },
  });
  const signed = (type: string, body = JSON.stringify({ id: "evt_1", type, data: { object: { id: "cs_1" } } })) => ({
    body,
    signature: Stripe.webhooks.generateTestHeaderString({ payload: body, secret }),
  });
  const read = ({ body, signature }: { body: string; signature: string | null }) =>
    Effect.runPromiseExit(checkout.webhookSession(body, signature));

  it("names the session of a signed settling event, ignores other events, and refuses a bad signature", async () => {
    for (const type of ["checkout.session.completed", "checkout.session.async_payment_succeeded"])
      expect(await read(signed(type))).toEqual(Exit.succeed("cs_1"));
    expect(await read(signed("checkout.session.expired"))).toEqual(Exit.succeed(null));
    const good = signed("checkout.session.completed");
    // The same signature over a different body (a forged session), or none at all.
    expect(Exit.isFailure(await read({ ...good, body: good.body.replace("cs_1", "cs_2") }))).toBe(true);
    expect(Exit.isFailure(await read({ ...good, signature: null }))).toBe(true);
  });
});
