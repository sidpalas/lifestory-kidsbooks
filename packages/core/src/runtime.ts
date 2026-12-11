import { Config, Effect, Layer, ManagedRuntime } from "effect";

import { Auth } from "./auth.ts";
import { AppConfig } from "./config.ts";
import { Database } from "./database.ts";
import { Generations } from "./generations.ts";
import { FakeImageProvider } from "./image-provider.ts";
import { Jobs } from "./jobs.ts";
import { Mailer } from "./mailer.ts";
import { LiveTogether, PaymentsLayer } from "./payments.ts";
import { FakePhotoCheck, OpenAIPhotoCheck } from "./photo-check.ts";
import { FakePrintProvider, NoPrintProvider } from "./printing.ts";
import { LuluPrintProvider } from "./providers/lulu.ts";
import { OpenAIImageProvider } from "./providers/openai.ts";
import { ObjectStorage } from "./storage.ts";

/** IMAGE_PROVIDER picks the provider: `fake` (the default; development, tests, CI) or `openai` (D56). */
const ImageProviderLayer = Layer.unwrap(
  Effect.map(
    Config.Literals(["fake", "openai"], "IMAGE_PROVIDER").pipe(Config.withDefault("fake" as const)),
    (provider) => ({ fake: FakeImageProvider, openai: OpenAIImageProvider })[provider],
  ),
);

/** PHOTO_CHECK picks the photo check: `fake` (the default; refuses `two-faces` photos) or `openai` (D56). */
const PhotoCheckLayer = Layer.unwrap(
  Effect.map(
    Config.Literals(["fake", "openai"], "PHOTO_CHECK").pipe(Config.withDefault("fake" as const)),
    (check) => ({ fake: FakePhotoCheck, openai: OpenAIPhotoCheck })[check],
  ),
);

/**
 * PRINT_PROVIDER picks the printer (D63): `off` (the default, so a deployment prints nothing until it's configured;
 * paid, approved books wait as held), `fake` (development, tests, CI; .env.example sets it), or `lulu` (its sandbox
 * unless LULU_ENV=production).
 */
const PrintProviderLayer = Layer.unwrap(
  Effect.map(
    Config.Literals(["off", "fake", "lulu"], "PRINT_PROVIDER").pipe(Config.withDefault("off" as const)),
    (provider) => ({ off: NoPrintProvider, fake: FakePrintProvider, lulu: LuluPrintProvider })[provider],
  ),
);

/**
 * The services every task needs. The worker builds its ManagedRuntime from this layer: no task takes payments, so it
 * reads no Stripe settings (apps/worker checks at compile time that every task's requirements are here).
 */
export const WorkerLayer = ImageProviderLayer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Auth.layer,
      Jobs.layer,
      ObjectStorage.layer,
      Generations.layer,
      PhotoCheckLayer,
      PrintProviderLayer,
      LiveTogether,
    ),
  ),
  Layer.provideMerge(Mailer.layer),
  Layer.provideMerge(Database.layer),
  Layer.provideMerge(AppConfig.layer),
);

export type WorkerServices = Layer.Success<typeof WorkerLayer>;

export const makeWorkerRuntime = () => ManagedRuntime.make(WorkerLayer);

/**
 * Every server-side service, wired once. The web server (and the command-line scripts) build one ManagedRuntime from
 * this layer and run all their Effects through it.
 */
export const ServerLayer = Layer.merge(WorkerLayer, PaymentsLayer);

export type ServerServices = Layer.Success<typeof ServerLayer>;

export const makeServerRuntime = () => ManagedRuntime.make(ServerLayer);
export type ServerRuntime = ReturnType<typeof makeServerRuntime>;
