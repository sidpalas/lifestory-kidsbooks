// The print provider's status webhook (D63): POST /api/print/webhook. Lulu sends PRINT_JOB_STATUS_CHANGED here, signed
// with the API secret; anything unsigned is refused with 401. A report only moves a print order forward, so a repeated
// or late one changes nothing. Any other failure answers 500, and the provider retries.
import { PrintProvider, recordPrintUpdate } from "@lifestory/core";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { serverRuntime } from "~/server/runtime";

export const Route = createFileRoute("/api/print/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await request.text();
        return serverRuntime().runPromise(
          Effect.gen(function* () {
            const provider = yield* PrintProvider;
            const state = yield* provider.readWebhook(body, request.headers).pipe(Effect.orDie);
            if (!state) return new Response("Not a signed print job update", { status: 401 });
            const recorded = yield* recordPrintUpdate(provider.name, state);
            return Response.json(recorded);
          }),
        );
      },
    },
  },
});
