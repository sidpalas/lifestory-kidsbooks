// A book's printing for the operator (D63): what the print order is doing, and sending a held one again. The domain
// logic and the operator check are in @lifestory/core (tasks/print-order.ts).
import { Auth, listOrderedBooks, printView, resendPrint, setBookHidden } from "@lifestory/core";
import {
  Forbidden,
  InvalidInput,
  JobError,
  NotAuthenticated,
  NotFound,
  OrderedBook,
  PrintView,
  ResultSchema,
} from "@lifestory/core/contracts";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { Effect, Schema } from "effect";

import { runEffect } from "./runtime.ts";

const currentUser = Auth.use((auth) => auth.requireUser(getRequest().headers));
const BookId = Schema.Struct({ bookId: Schema.String });

export const PrintViewResult = ResultSchema(PrintView, Schema.Union([NotAuthenticated, Forbidden]));

export const printViewFn = createServerFn({ method: "GET" })
  .validator(Schema.toStandardSchemaV1(BookId))
  .handler(({ data }) =>
    runEffect(PrintViewResult, currentUser.pipe(Effect.flatMap((user) => printView(user, data.bookId)))),
  );

/** Every ordered book for the operator's overview (`/admin/books`), with its stage and what needs them. */
export const OrderedBooksResult = ResultSchema(Schema.Array(OrderedBook), Schema.Union([NotAuthenticated, Forbidden]));

export const listOrderedBooksFn = createServerFn({ method: "GET" }).handler(() =>
  runEffect(OrderedBooksResult, currentUser.pipe(Effect.flatMap(listOrderedBooks))),
);

export const SetBookHiddenResult = ResultSchema(
  Schema.Struct({ ok: Schema.Boolean }),
  Schema.Union([NotAuthenticated, Forbidden, NotFound]),
);

/** Hides an ordered book from Admin's lists, or shows it again; nothing else about the book changes. */
export const setBookHiddenFn = createServerFn({ method: "POST" })
  .validator(Schema.toStandardSchemaV1(Schema.Struct({ bookId: Schema.String, hidden: Schema.Boolean })))
  .handler(({ data }) =>
    runEffect(
      SetBookHiddenResult,
      currentUser.pipe(
        Effect.flatMap((user) => setBookHidden(user, data)),
        Effect.as({ ok: true }),
      ),
    ),
  );

export const ResendPrintResult = ResultSchema(
  Schema.Struct({ ok: Schema.Boolean }),
  Schema.Union([NotAuthenticated, Forbidden, InvalidInput, JobError]),
);

export const resendPrintFn = createServerFn({ method: "POST" })
  .validator(Schema.toStandardSchemaV1(BookId))
  .handler(({ data }) =>
    runEffect(
      ResendPrintResult,
      currentUser.pipe(
        Effect.flatMap((user) => resendPrint(user, data.bookId)),
        Effect.as({ ok: true }),
      ),
    ),
  );
