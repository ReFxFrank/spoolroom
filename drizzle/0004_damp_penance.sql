CREATE TABLE `printer_sync_account` (
	`id` integer PRIMARY KEY NOT NULL,
	`region` text DEFAULT 'us' NOT NULL,
	`email` text NOT NULL,
	`uid` text NOT NULL,
	`token_ciphertext` text NOT NULL,
	`token_obtained_at` integer NOT NULL,
	`token_expires_at` integer NOT NULL,
	`auth_state` text DEFAULT 'ok' NOT NULL,
	`auth_error` text,
	`auth_error_at` integer,
	`devices_fetched_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "printer_sync_account_single_row" CHECK("id" = 1),
	CONSTRAINT "printer_sync_account_region_chk" CHECK("region" in ('us')),
	CONSTRAINT "printer_sync_account_auth_state_chk" CHECK("auth_state" in ('ok', 'rejected')),
	CONSTRAINT "printer_sync_account_uid_digits" CHECK(length("uid") between 1 and 32 and "uid" not glob '*[^0-9]*'),
	CONSTRAINT "printer_sync_account_email_not_blank" CHECK(length(trim("email")) > 0),
	CONSTRAINT "printer_sync_account_token_format" CHECK("token_ciphertext" like 'v1.%'),
	CONSTRAINT "printer_sync_account_expiry_chk" CHECK("token_expires_at" > "token_obtained_at")
);
--> statement-breakpoint
CREATE TABLE `printer_sync_ams_baselines` (
	`spool_id` integer PRIMARY KEY NOT NULL,
	`anchor_event_id` integer NOT NULL,
	`ams_g` real NOT NULL,
	`remaining_g` real NOT NULL,
	`set_at` integer NOT NULL,
	FOREIGN KEY (`spool_id`) REFERENCES `spools`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `printer_sync_devices` (
	`serial` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`model_code` text,
	`product_name` text,
	`online` integer,
	`last_status_request_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "printer_sync_devices_serial_chk" CHECK(length("serial") between 6 and 32 and "serial" not glob '*[^0-9A-Z]*'),
	CONSTRAINT "printer_sync_devices_name_not_blank" CHECK(length(trim("name")) > 0)
);
--> statement-breakpoint
CREATE TABLE `printer_sync_log` (
	`id` integer PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`serial` text,
	`kind` text NOT NULL,
	`detail` text,
	CONSTRAINT "printer_sync_log_kind_chk" CHECK("kind" in ('account', 'connect', 'disconnect', 'auth_rejected', 'full_frame', 'tray_change', 'printer_online', 'printer_offline', 'status_request', 'http', 'watchdog', 'error')),
	CONSTRAINT "printer_sync_log_detail_len" CHECK("detail" is null or length("detail") <= 500)
);
--> statement-breakpoint
CREATE INDEX `printer_sync_log_at_idx` ON `printer_sync_log` (`at`);--> statement-breakpoint
CREATE INDEX `printer_sync_log_serial_at_idx` ON `printer_sync_log` (`serial`,`at`);--> statement-breakpoint
CREATE INDEX `printer_sync_log_kind_at_idx` ON `printer_sync_log` (`kind`,`at`);--> statement-breakpoint
CREATE TABLE `printer_sync_print_jobs` (
	`id` integer PRIMARY KEY NOT NULL,
	`serial` text NOT NULL,
	`task_id` text,
	`subtask_id` text,
	`subtask_name` text,
	`status` text DEFAULT 'running' NOT NULL,
	`result` text,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`observed_from_start` integer DEFAULT false NOT NULL,
	`last_percent` integer,
	`snapshot` text DEFAULT '[]' NOT NULL,
	`timeline` text DEFAULT '[]' NOT NULL,
	`fetch_attempts` integer DEFAULT 0 NOT NULL,
	`next_fetch_at` integer,
	`last_fetch_error` text,
	`cloud_task_id` text,
	`cloud_status` integer,
	`cloud_weight_g` real,
	`review_reason` text,
	`booked_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "printer_sync_print_jobs_status_chk" CHECK("status" in ('running', 'awaiting_task', 'booked', 'needs_review', 'dismissed')),
	CONSTRAINT "printer_sync_print_jobs_result_chk" CHECK("result" is null or "result" in ('FINISH', 'FAILED', 'UNKNOWN')),
	CONSTRAINT "printer_sync_print_jobs_snapshot_json" CHECK(json_valid("snapshot") and json_type("snapshot") = 'array'),
	CONSTRAINT "printer_sync_print_jobs_timeline_json" CHECK(json_valid("timeline") and json_type("timeline") = 'array'),
	CONSTRAINT "printer_sync_print_jobs_attempts_chk" CHECK("fetch_attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `printer_sync_print_jobs_task_uq` ON `printer_sync_print_jobs` (`serial`,`task_id`) WHERE "task_id" is not null;--> statement-breakpoint
CREATE INDEX `printer_sync_print_jobs_status_idx` ON `printer_sync_print_jobs` (`status`,`next_fetch_at`);--> statement-breakpoint
CREATE INDEX `printer_sync_print_jobs_serial_idx` ON `printer_sync_print_jobs` (`serial`,`started_at`);--> statement-breakpoint
CREATE TABLE `printer_sync_print_usage` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`unit_index` integer NOT NULL,
	`tray_index` integer NOT NULL,
	`spool_id` integer,
	`grams` real NOT NULL,
	`factor` real DEFAULT 1 NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`filament_type` text,
	`usage_event_id` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `printer_sync_print_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`spool_id`) REFERENCES `spools`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`usage_event_id`) REFERENCES `usage_events`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "printer_sync_print_usage_status_chk" CHECK("status" in ('booked', 'skipped', 'unbooked')),
	CONSTRAINT "printer_sync_print_usage_grams_chk" CHECK("grams" >= 0),
	CONSTRAINT "printer_sync_print_usage_factor_chk" CHECK("factor" >= 0 and "factor" <= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `printer_sync_print_usage_slot_uq` ON `printer_sync_print_usage` (`job_id`,`unit_index`,`tray_index`);--> statement-breakpoint
CREATE INDEX `printer_sync_print_usage_spool_idx` ON `printer_sync_print_usage` (`spool_id`);--> statement-breakpoint
CREATE TABLE `printer_sync_prompts` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`serial` text,
	`unit_index` integer,
	`tray_index` integer,
	`location_id` integer,
	`print_job_id` integer,
	`dedupe_key` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`resolved_at` integer,
	`resolution` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`print_job_id`) REFERENCES `printer_sync_print_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "printer_sync_prompts_kind_chk" CHECK("kind" in ('printer_setup', 'claim', 'assign', 'print_review')),
	CONSTRAINT "printer_sync_prompts_status_chk" CHECK("status" in ('open', 'resolved', 'dismissed', 'expired')),
	CONSTRAINT "printer_sync_prompts_payload_json" CHECK(json_valid("payload") and json_type("payload") = 'object')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `printer_sync_prompts_open_uq` ON `printer_sync_prompts` (`dedupe_key`) WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX `printer_sync_prompts_status_idx` ON `printer_sync_prompts` (`status`,`kind`);--> statement-breakpoint
CREATE TABLE `printer_sync_rfid_tags` (
	`tag_uid` text PRIMARY KEY NOT NULL,
	`spool_id` integer NOT NULL,
	`tray_uuid` text,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	FOREIGN KEY (`spool_id`) REFERENCES `spools`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "printer_sync_rfid_tags_uid_chk" CHECK(length("tag_uid") between 4 and 64 and "tag_uid" not glob '*[^0-9A-F]*')
);
--> statement-breakpoint
CREATE INDEX `printer_sync_rfid_tags_spool_idx` ON `printer_sync_rfid_tags` (`spool_id`);--> statement-breakpoint
CREATE TABLE `printer_sync_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`status_requests_enabled` integer DEFAULT false NOT NULL,
	`mqtt_client_id` text NOT NULL,
	`status_requests_paused_until` integer,
	`status_requests_paused_reason` text,
	`cloud_cooldown` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "printer_sync_settings_single_row" CHECK("id" = 1),
	CONSTRAINT "printer_sync_settings_bool_chk" CHECK("status_requests_enabled" in (0, 1)),
	CONSTRAINT "printer_sync_settings_cooldown_json" CHECK("cloud_cooldown" is null or json_valid("cloud_cooldown") and json_type("cloud_cooldown") = 'object'),
	CONSTRAINT "printer_sync_settings_client_id_chk" CHECK("mqtt_client_id" glob 'spoolroom-[0-9a-f]*' and length("mqtt_client_id") between 14 and 64)
);
--> statement-breakpoint
CREATE TABLE `printer_sync_slot_assignments` (
	`location_id` integer PRIMARY KEY NOT NULL,
	`spool_id` integer NOT NULL,
	`fingerprint` text,
	`source` text NOT NULL,
	`assigned_at` integer NOT NULL,
	FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`spool_id`) REFERENCES `spools`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "printer_sync_slot_assignments_source_chk" CHECK("source" in ('manual', 'claim', 'adopted'))
);
--> statement-breakpoint
CREATE INDEX `printer_sync_slot_assignments_spool_idx` ON `printer_sync_slot_assignments` (`spool_id`);--> statement-breakpoint
CREATE TABLE `printer_sync_state` (
	`serial` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`saved_at` integer NOT NULL,
	CONSTRAINT "printer_sync_state_json" CHECK(json_valid("state") and json_type("state") = 'object')
);
--> statement-breakpoint
CREATE TABLE `printer_sync_trays` (
	`id` integer PRIMARY KEY NOT NULL,
	`serial` text NOT NULL,
	`unit_index` integer NOT NULL,
	`tray_index` integer NOT NULL,
	`occupied` integer,
	`settled` integer DEFAULT false NOT NULL,
	`tray_uuid` text,
	`tag_uid` text,
	`filament_id` text,
	`tray_id_name` text,
	`tray_type` text,
	`sub_brands` text,
	`color` text,
	`colors` text DEFAULT '[]' NOT NULL,
	`remain_pct` integer,
	`remain_g` real,
	`weight_g` real,
	`fingerprint` text,
	`observed_at` integer NOT NULL,
	`remain_changed_at` integer,
	CONSTRAINT "printer_sync_trays_occupied_chk" CHECK("occupied" is null or "occupied" in (0, 1)),
	CONSTRAINT "printer_sync_trays_settled_chk" CHECK("settled" in (0, 1)),
	CONSTRAINT "printer_sync_trays_colors_json" CHECK(json_valid("colors") and json_type("colors") = 'array'),
	CONSTRAINT "printer_sync_trays_index_chk" CHECK("unit_index" >= 0 and "tray_index" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `printer_sync_trays_slot_uq` ON `printer_sync_trays` (`serial`,`unit_index`,`tray_index`);--> statement-breakpoint
CREATE INDEX `printer_sync_trays_uuid_idx` ON `printer_sync_trays` (`tray_uuid`);--> statement-breakpoint
ALTER TABLE `usage_events` ADD `print_task_id` text;--> statement-breakpoint
ALTER TABLE `usage_events` ADD `by_printer` integer;--> statement-breakpoint
ALTER TABLE `catalog_items` ADD `tag_color_code` text;--> statement-breakpoint
CREATE INDEX `catalog_items_tag_color_idx` ON `catalog_items` (`bambu_filament_id`,`tag_color_code`);--> statement-breakpoint
ALTER TABLE `catalog_sources` ADD `parser_version` integer;