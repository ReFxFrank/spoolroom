CREATE TABLE `shopping_items` (
	`id` integer PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`subject_key` text,
	`product_id` integer,
	`accessory_spec_key` text,
	`title` text NOT NULL,
	`quantity` integer DEFAULT 1 NOT NULL,
	`quantity_set_by_user` integer DEFAULT false NOT NULL,
	`store_url` text,
	`note` text,
	`checked_at` integer,
	`checked_by_member_id` integer,
	`dismissed_at` integer,
	`done_at` integer,
	`done_reason` text,
	`created_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "shopping_items_source_chk" CHECK("source" in ('staple', 'accessory', 'manual')),
	CONSTRAINT "shopping_items_done_reason_chk" CHECK("done_reason" is null or "done_reason" in ('restocked', 'received', 'cleared')),
	CONSTRAINT "shopping_items_done_pair_chk" CHECK(("done_at" is null) = ("done_reason" is null)),
	CONSTRAINT "shopping_items_subject_chk" CHECK(("source" = 'manual') = ("subject_key" is null)),
	CONSTRAINT "shopping_items_title_chk" CHECK(length(trim("title")) between 1 and 200),
	CONSTRAINT "shopping_items_quantity_chk" CHECK("quantity" between 1 and 999),
	CONSTRAINT "shopping_items_url_chk" CHECK("store_url" is null or length("store_url") <= 2000),
	CONSTRAINT "shopping_items_note_chk" CHECK("note" is null or length("note") <= 500)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shopping_items_open_subject_uq` ON `shopping_items` (`subject_key`) WHERE "done_at" is null and "subject_key" is not null;--> statement-breakpoint
CREATE INDEX `shopping_items_done_idx` ON `shopping_items` (`done_at`);--> statement-breakpoint
CREATE INDEX `shopping_items_product_idx` ON `shopping_items` (`product_id`);--> statement-breakpoint
CREATE TABLE `alert_config` (
	`id` integer PRIMARY KEY NOT NULL,
	`discord_url` text,
	`discord_saved_at` integer,
	`discord_last_test_at` integer,
	`discord_last_result` text,
	`baseline_at` integer,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "alert_config_singleton_chk" CHECK("id" = 1)
);
--> statement-breakpoint
CREATE TABLE `alerts` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`subject_key` text NOT NULL,
	`severity` text NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`href` text DEFAULT '/shopping' NOT NULL,
	`opened_at` integer NOT NULL,
	`cleared_at` integer,
	`read_at` integer,
	`dismissed_at` integer,
	`push_status` text DEFAULT 'pending' NOT NULL,
	`push_detail` text,
	`push_at` integer,
	`discord_status` text DEFAULT 'pending' NOT NULL,
	`discord_detail` text,
	`discord_at` integer,
	CONSTRAINT "alerts_kind_chk" CHECK("kind" in ('low_stock', 'accessory_low', 'sync_token_expired', 'sync_token_expiring', 'sync_down', 'label_photo_cap')),
	CONSTRAINT "alerts_severity_chk" CHECK("severity" in ('info', 'warning', 'error')),
	CONSTRAINT "alerts_push_status_chk" CHECK("push_status" in ('pending', 'sent', 'failed', 'skipped')),
	CONSTRAINT "alerts_discord_status_chk" CHECK("discord_status" in ('pending', 'sent', 'failed', 'skipped')),
	CONSTRAINT "alerts_subject_chk" CHECK(length("subject_key") between 1 and 120)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alerts_open_subject_uq` ON `alerts` (`subject_key`) WHERE "cleared_at" is null;--> statement-breakpoint
CREATE INDEX `alerts_opened_idx` ON `alerts` (`opened_at`);--> statement-breakpoint
CREATE INDEX `alerts_cleared_idx` ON `alerts` (`cleared_at`);--> statement-breakpoint
CREATE TABLE `push_subscriptions` (
	`id` integer PRIMARY KEY NOT NULL,
	`member_id` integer,
	`endpoint` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`device_label` text DEFAULT 'This device' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`last_success_at` integer,
	`last_error_at` integer,
	`last_error` text,
	CONSTRAINT "push_subscriptions_endpoint_chk" CHECK("endpoint" like 'https://%' and length("endpoint") <= 2000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_subscriptions_endpoint_uq` ON `push_subscriptions` (`endpoint`);--> statement-breakpoint
CREATE INDEX `push_subscriptions_member_idx` ON `push_subscriptions` (`member_id`);