CREATE TABLE `sale_price_history` (
	`id` integer PRIMARY KEY NOT NULL,
	`product_id` integer NOT NULL,
	`price_cents` integer NOT NULL,
	`currency` text NOT NULL,
	`available` integer,
	`at` integer NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sale_price_history_price_chk" CHECK("price_cents" > 0),
	CONSTRAINT "sale_price_history_currency_chk" CHECK(length("currency") = 3 and "currency" not glob '*[^A-Z]*')
);
--> statement-breakpoint
CREATE INDEX `sale_price_history_product_idx` ON `sale_price_history` (`product_id`,`at`);--> statement-breakpoint
CREATE TABLE `sale_watches` (
	`id` integer PRIMARY KEY NOT NULL,
	`product_id` integer NOT NULL,
	`page_url` text NOT NULL,
	`host` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`reader` text,
	`variant_ref` text,
	`price_cents` integer,
	`currency` text,
	`available` integer,
	`sale_from_cents` integer,
	`sale_at` integer,
	`lowest_cents` integer,
	`lowest_at` integer,
	`read_at` integer,
	`checked_at` integer,
	`next_check_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`manual_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sale_watches_status_chk" CHECK("status" in ('pending', 'ok', 'unreadable', 'error', 'blocked')),
	CONSTRAINT "sale_watches_reader_chk" CHECK("reader" is null or "reader" in ('shopify', 'jsonld')),
	CONSTRAINT "sale_watches_page_url_chk" CHECK("page_url" like 'https://%' and length("page_url") <= 2048),
	CONSTRAINT "sale_watches_price_chk" CHECK("price_cents" is null or "price_cents" > 0),
	CONSTRAINT "sale_watches_currency_chk" CHECK("currency" is null or (length("currency") = 3 and "currency" not glob '*[^A-Z]*'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sale_watches_product_uq` ON `sale_watches` (`product_id`);--> statement-breakpoint
CREATE INDEX `sale_watches_next_check_idx` ON `sale_watches` (`next_check_at`);