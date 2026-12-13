CREATE TABLE `offline_writes` (
	`key` text PRIMARY KEY NOT NULL,
	`op` text NOT NULL,
	`member_id` integer,
	`occurred_at` integer NOT NULL,
	`processed_at` integer NOT NULL,
	`result` text NOT NULL,
	CONSTRAINT "offline_writes_key_len" CHECK(length("key") between 1 and 64)
);
--> statement-breakpoint
CREATE INDEX `offline_writes_processed_at_idx` ON `offline_writes` (`processed_at`);