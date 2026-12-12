import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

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
  it("needs Stripe's settings, and refuses a live key unless live charging is enabled", async () => {
    expect(Exit.isFailure(await payments({}))).toBe(true);
    for (const key of ["sk_live_abc", "rk_live_abc"])
      expect(Exit.isFailure(await payments({ STRIPE_SECRET_KEY: key, ...stripeEnv }))).toBe(true);
    const test = await payments({ STRIPE_SECRET_KEY: "sk_test_abc", ...stripeEnv });
    expect(Exit.isSuccess(test) && test.value.checkout).not.toBeNull();
    const live = { STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_LIVE: "enabled", ...stripeEnv };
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
  const stripe = { STRIPE_LIVE: "enabled" };
  const lulu = { PRINT_PROVIDER: "lulu", LULU_ENV: "production" };

  it("refuses exactly one of Stripe and Lulu live, whichever it is", async () => {
    expect(await starts({})).toBe(true);
    expect(await starts({ ...stripe, ...lulu })).toBe(true);
    expect(await starts({ ...stripe, PRINT_PROVIDER: "lulu" })).toBe(false);
    expect(await starts({ ...stripe, PRINT_PROVIDER: "fake", LULU_ENV: "production" })).toBe(false);
    expect(await starts({ ...lulu, STRIPE_LIVE: "disabled" })).toBe(false);
    // The worker's environment: the flags without Stripe's secrets.
    expect(await starts({ STRIPE_LIVE: "disabled", PRINT_PROVIDER: "lulu" })).toBe(true);
  });
});

it("offers exactly the quoted shipping rate and collects a phone and US address even when Stripe requires no payment", async () => {
  // Exercise the Stripe SDK path that the emulator doesn't implement (inline prices and shipping rates).
  const requests: URLSearchParams[] = [];
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/v1/shipping_rates/")) {
      res.end(JSON.stringify({ fixed_amount: { currency: "usd", amount: req.url.endsWith("faster") ? 975 : 0 } }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push(new URLSearchParams(body));
      res.end(
        JSON.stringify({
          id: "cs_test",
          status: "complete",
          payment_status: "no_payment_required",
          currency: "usd",
          amount_total: 0,
          metadata: { orderId: "one", format: "paperback" },
          customer_details: { phone: "5555550123" },
          collected_information: { shipping_details: { name: "Pat", address: { country: "US", city: "Austin" } } },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const checkout = makeStripeCheckout({
      apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      secretKey: "rk_test_local",
      webhookSecret: "unused",
      priceIds: { paperback: "price_p", hardcover: "price_h" },
      shippingRates: { standard: "standard", faster: "faster" },
    });
    expect(await Effect.runPromise(checkout.fasterShippingCents)).toBe(975);
    for (const [shippingSpeed, discountedCents] of [
      ["standard", 0],
      ["faster", 1875],
    ] as const) {
      const session = await Effect.runPromise(
        checkout.create({
          format: "paperback",
          orderId: "one",
          bookId: "book",
          discountedCents,
          shippingSpeed,
          email: "parent@example.com",
          successUrl: "https://example.com/success",
          cancelUrl: "https://example.com/cancel",
          idempotencyKey: shippingSpeed,
        }),
      );
      const data = requests.at(-1)!;
      expect(data.get("line_items[0][price_data][unit_amount]")).toBe(String(discountedCents));
      expect(data.get("shipping_options[0][shipping_rate]")).toBe(shippingSpeed);
      expect(data.has("shipping_options[1][shipping_rate]")).toBe(false);
      expect(data.get("shipping_address_collection[allowed_countries][0]")).toBe("US");
      expect(data.get("phone_number_collection[enabled]")).toBe("true");
      if (!discountedCents)
        expect(session).toMatchObject({
          paid: false,
          noPaymentRequired: true,
          amountCents: 0,
          currency: "USD",
          shipping: { name: "Pat", phone: "5555550123", address: { city: "Austin" } },
        });
    }
  } finally {
    server.close();
  }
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
    for (const type of [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.expired",
    ])
      expect(await read(signed(type))).toEqual(Exit.succeed("cs_1"));
    expect(await read(signed("customer.created"))).toEqual(Exit.succeed(null));
    const good = signed("checkout.session.completed");
    // The same signature over a different body (a forged session), or none at all.
    expect(Exit.isFailure(await read({ ...good, body: good.body.replace("cs_1", "cs_2") }))).toBe(true);
    expect(Exit.isFailure(await read({ ...good, signature: null }))).toBe(true);
  });
});
