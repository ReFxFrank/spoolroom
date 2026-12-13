CREATE TABLE `tv_devices` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`model` text,
	`device_id` text,
	`token_hash` text,
	`paired_at` integer NOT NULL,
	`token_issued_at` integer,
	`approved_by_member_id` integer,
	`last_seen_at` integer,
	`last_ip` text,
	`revoked_at` integer,
	`revoked_reason` text,
	CONSTRAINT "tv_devices_name_chk" CHECK(length(trim("name")) between 1 and 100),
	CONSTRAINT "tv_devices_model_chk" CHECK("model" is null or length("model") <= 100),
	CONSTRAINT "tv_devices_device_id_chk" CHECK("device_id" is null or length("device_id") <= 128),
	CONSTRAINT "tv_devices_token_hash_chk" CHECK("token_hash" is null or (length("token_hash") = 64 and "token_hash" not glob '*[^0-9a-f]*'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tv_devices_token_hash_uq` ON `tv_devices` (`token_hash`) WHERE "token_hash" is not null;--> statement-breakpoint
CREATE INDEX `tv_devices_device_id_idx` ON `tv_devices` (`device_id`);--> statement-breakpoint
CREATE TABLE `tv_pairings` (
	`id` integer PRIMARY KEY NOT NULL,
	`pair_code` text NOT NULL,
	`poll_token_hash` text NOT NULL,
	`device_name` text NOT NULL,
	`device_model` text,
	`device_id` text,
	`ip` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_polled_at` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`decided_at` integer,
	`decided_by_member_id` integer,
	`tv_device_id` integer,
	`consumed_at` integer,
	FOREIGN KEY (`tv_device_id`) REFERENCES `tv_devices`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "tv_pairings_status_chk" CHECK("status" in ('pending', 'approved', 'declined', 'expired', 'consumed')),
	CONSTRAINT "tv_pairings_code_chk" CHECK(length("pair_code") = 6 and "pair_code" not glob '*[^ACDEFHJKMNPRTUVWXY3479]*'),
	CONSTRAINT "tv_pairings_poll_hash_chk" CHECK(length("poll_token_hash") = 64 and "poll_token_hash" not glob '*[^0-9a-f]*'),
	CONSTRAINT "tv_pairings_device_name_chk" CHECK(length(trim("device_name")) between 1 and 100),
	CONSTRAINT "tv_pairings_device_model_chk" CHECK("device_model" is null or length("device_model") <= 100),
	CONSTRAINT "tv_pairings_device_id_chk" CHECK("device_id" is null or length("device_id") <= 128),
	CONSTRAINT "tv_pairings_expiry_chk" CHECK("expires_at" > "created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tv_pairings_poll_token_hash_uq` ON `tv_pairings` (`poll_token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `tv_pairings_pending_code_uq` ON `tv_pairings` (`pair_code`) WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX `tv_pairings_status_expires_idx` ON `tv_pairings` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `tv_pairings_ip_created_idx` ON `tv_pairings` (`ip`,`created_at`);--> statement-breakpoint
CREATE INDEX `tv_pairings_created_idx` ON `tv_pairings` (`created_at`);