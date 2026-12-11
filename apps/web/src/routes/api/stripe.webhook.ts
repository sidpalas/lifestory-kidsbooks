// Stripe's webhook (D64): a signed event about a Checkout session settles its order. The body is only trusted to name
// the session; `settleCheckout` re-reads it from Stripe and is safe to run for every retry and duplicate delivery.
// Answers 400 on a bad signature (Stripe retries nothing then), 200 otherwise, and 404 when payments are off.
import { Payments, settleCheckout } from "@lifestory/core";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { serverRuntime } from "~/server/runtime";

export const Route = createFileRoute("/api/stripe/webhook")({
  server: {
    handlers: {
      POST: ({ request }) =>
        serverRuntime().runPromise(
          Effect.gen(function* () {
            const { checkout } = yield* Payments;
            if (!checkout) return new Response("Payments are off", { status: 404 });
            const body = yield* Effect.promise(() => request.text());
            const sessionId = yield* checkout.webhookSession(body, request.headers.get("stripe-signature"));
            if (sessionId) yield* settleCheckout(sessionId);
            return Response.json({ received: true });
          }).pipe(
            Effect.catchTag("InvalidInput", (error) => Effect.succeed(new Response(error.message, { status: 400 }))),
          ),
        ),
    },
  },
});
