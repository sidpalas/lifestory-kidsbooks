ALTER TABLE "book" ADD COLUMN "admin_hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "book" ADD COLUMN "admin_hidden_by" text;--> statement-breakpoint
ALTER TABLE "book" ADD CONSTRAINT "book_admin_hidden_by_user_id_fk" FOREIGN KEY ("admin_hidden_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;