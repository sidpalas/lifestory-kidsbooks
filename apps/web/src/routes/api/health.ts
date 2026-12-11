// Readiness check for container hosts and deploy verification: reads Postgres and reports how many migrations
// are applied, the commit this web process runs, the workers that beat recently (with their commits), and a
// presigned URL of STORAGE_PROBE that lives 10 minutes. Public, and returns no user data. Its status is the web app's
// alone: a missing worker or an unreachable bucket must not fail the web service's own healthcheck, so the post-deploy
// check (apps/web/scripts/check-deploy.ts) judges `workers` and fetches `storageProbe`.
import { AppConfig, countAppliedMigrations, liveWorkers, ObjectStorage, STORAGE_PROBE } from "@lifestory/core";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { serverRuntime } from "~/server/runtime";

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: () =>
        serverRuntime().runPromise(
          Effect.all({
            migrations: countAppliedMigrations,
            config: AppConfig,
            workers: liveWorkers,
            // Signing only, no request: the bucket's reachability doesn't decide this status.
            storageProbe: ObjectStorage.use((storage) =>
              storage.presign(STORAGE_PROBE.key, "GET", { expiresInSeconds: 600 }),
            ).pipe(Effect.orDie),
          }).pipe(
            Effect.map(({ migrations, config, workers, storageProbe }) =>
              Response.json({ status: "ok", migrations, version: config.version, workers, storageProbe }),
            ),
          ),
        ),
    },
  },
});
