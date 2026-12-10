// Development-only stand-in for the fake printer's webhook (D63): GET /__dev/print/<bookId>?status=in_production
// (or shipped, delivered, rejected, canceled, failed; `tracking` adds a tracking URL) reports that status for the
// book's fake print job, through the same recordPrintUpdate the real webhook uses. Only for print orders the fake
// provider took. Returns 404 unless DEV_LOGIN_ENABLED=true and NODE_ENV isn't production.
import { PrintStatus, reportFakePrintStatus } from "@lifestory/core";
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";

import { devRouteNotFound, devRoutesEnabled } from "~/lib/dev-routes";
import { serverRuntime } from "~/server/runtime";

export const Route = createFileRoute("/__dev/print/$bookId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!devRoutesEnabled()) return devRouteNotFound();
        const url = new URL(request.url);
        const status = Schema.decodeUnknownOption(PrintStatus)(url.searchParams.get("status"));
        if (status._tag === "None") return new Response("status: one of PrintStatus", { status: 400 });
        const tracking = url.searchParams.get("tracking");
        const recorded = await serverRuntime().runPromise(
          reportFakePrintStatus(params.bookId, status.value, tracking ? [tracking] : []),
        );
        return recorded.known
          ? Response.json(recorded)
          : new Response("No fake print job for this book", { status: 404 });
      },
    },
  },
});
