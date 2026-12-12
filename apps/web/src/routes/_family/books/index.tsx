import { NotAuthenticated, unwrapResult } from "@lifestory/core/contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { ShellPage } from "~/components/app-shell";
import { FamilyBooks, FamilyDrafts } from "~/components/family-library";
import { FamilyLibraryResult, getFamilyLibrary } from "~/server/books";

export const Route = createFileRoute("/_family/books/")({
  loader: async () => {
    try {
      return unwrapResult(FamilyLibraryResult)(await getFamilyLibrary());
    } catch (error) {
      if (error instanceof NotAuthenticated) throw redirect({ to: "/sign-in" });
      throw error;
    }
  },
  component: function Books() {
    const { books, drafts, canEdit } = Route.useLoaderData();
    return (
      <ShellPage
        title="Our books"
        description={
          drafts.length
            ? "Continue a draft before it expires."
            : canEdit
              ? "Review your pages or follow an order through printing and delivery."
              : "The family's personalized books."
        }
      >
        <FamilyDrafts drafts={drafts} />
        {drafts.length && books.length ? <h2 className="text-lg font-semibold">Ordered books</h2> : null}
        {(!drafts.length || books.length > 0) && <FamilyBooks books={books} canEdit={canEdit} />}
      </ShellPage>
    );
  },
});
