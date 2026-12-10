CREATE TYPE "public"."print_status" AS ENUM('preparing', 'held', 'submitted', 'in_production', 'shipped', 'delivered', 'rejected', 'canceled', 'failed');--> statement-breakpoint
CREATE TABLE "print_order" (
	"id" text PRIMARY KEY NOT NULL,
	"book_order_id" text NOT NULL,
	"book_id" text NOT NULL,
	"proof_id" text NOT NULL,
	"status" "print_status" DEFAULT 'preparing' NOT NULL,
	"provider" text NOT NULL,
	"product" text,
	"shipping_level" text,
	"interior_pages" integer,
	"interior_key" text,
	"cover_key" text,
	"task_id" text,
	"provider_job_id" text,
	"provider_status" text,
	"message" text,
	"tracking_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cost" jsonb,
	"submitted_at" timestamp with time zone,
	"shipped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "print_order_book_order_id_unique" UNIQUE("book_order_id")
);
--> statement-breakpoint
ALTER TABLE "print_order" ADD CONSTRAINT "print_order_book_order_id_book_order_id_fk" FOREIGN KEY ("book_order_id") REFERENCES "public"."book_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_order" ADD CONSTRAINT "print_order_book_id_book_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."book"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_order" ADD CONSTRAINT "print_order_proof_id_proof_id_fk" FOREIGN KEY ("proof_id") REFERENCES "public"."proof"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "print_order_book_idx" ON "print_order" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "print_order_job_idx" ON "print_order" USING btree ("provider","provider_job_id");