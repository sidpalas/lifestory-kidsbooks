// Creates what payment (D64) needs in a Stripe account, or finds it from an earlier run: the paperback and hardcover
// Prices, the standard and faster Shipping Rates, and optionally the webhook endpoint. Prints the IDs to put in
// `.env` or `.railway/railway.ts`. Uses STRIPE_SECRET_KEY; a live key needs STRIPE_LIVE=enabled, as the app does.
//
//   mise run stripe:setup                                  # prices and shipping rates
//   mise run stripe:setup -- --webhook <url> --secret-file <path>
//
// A new endpoint's signing secret is shown once by Stripe: it goes to --secret-file (owner-only), never to stdout.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { Stripe } from "stripe";

/** Sid, 2026-12-10 (D64): what a parent pays, US standard shipping included, and the faster-shipping upcharge. */
const PRICES = [
  { lookupKey: "lifestory_paperback", name: "Personalized picture book, paperback", cents: 3900 },
  { lookupKey: "lifestory_hardcover", name: "Personalized picture book, hardcover", cents: 4900 },
] as const;
const RATES = [
  { key: "standard", name: "Standard shipping", cents: 0, days: [10, 20] },
  { key: "faster", name: "Faster shipping", cents: 1000, days: [5, 9] },
] as const;
const EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.expired",
] as const;

const { values } = parseArgs({ options: { webhook: { type: "string" }, "secret-file": { type: "string" } } });
const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!key) throw new Error("Set STRIPE_SECRET_KEY");
const live = /^(sk|rk)_live_/.test(key);
if (live && process.env.STRIPE_LIVE !== "enabled") throw new Error("A live key needs STRIPE_LIVE=enabled");
if (values.webhook && !values["secret-file"]) throw new Error("--webhook needs --secret-file for the signing secret");
const stripe = new Stripe(key);
console.log(`Stripe account in ${live ? "LIVE" : "test"} mode`);

const ids: Record<string, string> = {};
for (const price of PRICES) {
  const [found] = (await stripe.prices.list({ lookup_keys: [price.lookupKey], active: true })).data;
  const id =
    found?.id ??
    (
      await stripe.prices.create({
        currency: "usd",
        unit_amount: price.cents,
        lookup_key: price.lookupKey,
        product_data: { name: price.name },
      })
    ).id;
  ids[price.lookupKey === "lifestory_paperback" ? "STRIPE_PRICE_PAPERBACK" : "STRIPE_PRICE_HARDCOVER"] = id;
}
const rates = (await stripe.shippingRates.list({ active: true, limit: 100 })).data;
for (const rate of RATES) {
  const found = rates.find((candidate) => candidate.metadata.lifestory === rate.key);
  const id =
    found?.id ??
    (
      await stripe.shippingRates.create({
        type: "fixed_amount",
        display_name: rate.name,
        fixed_amount: { amount: rate.cents, currency: "usd" },
        delivery_estimate: {
          minimum: { unit: "business_day", value: rate.days[0] },
          maximum: { unit: "business_day", value: rate.days[1] },
        },
        metadata: { lifestory: rate.key },
      })
    ).id;
  ids[`STRIPE_SHIPPING_RATE_${rate.key.toUpperCase()}`] = id;
}
for (const [name, id] of Object.entries(ids)) console.log(`${name}=${id}`);

if (values.webhook) {
  const existing = (await stripe.webhookEndpoints.list({ limit: 100 })).data.find((e) => e.url === values.webhook);
  if (existing)
    console.log(
      `Webhook ${existing.id} already exists; its signing secret is in the dashboard (Developers → Webhooks).`,
    );
  else {
    const endpoint = await stripe.webhookEndpoints.create({
      url: values.webhook,
      enabled_events: [...EVENTS],
      description: "Lifestory: settles Checkout sessions (D64)",
    });
    writeFileSync(values["secret-file"]!, endpoint.secret!, { mode: 0o600 });
    console.log(`Webhook ${endpoint.id} created; its signing secret is in ${values["secret-file"]}`);
  }
}
