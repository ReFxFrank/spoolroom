CREATE TABLE `drying_session_spools` (
	`id` integer PRIMARY KEY NOT NULL,
	`session_id` integer NOT NULL,
	`spool_id` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `drying_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`spool_id`) REFERENCES `spools`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `drying_session_spools_uq` ON `drying_session_spools` (`session_id`,`spool_id`);--> statement-breakpoint
CREATE INDEX `drying_session_spools_spool_idx` ON `drying_session_spools` (`spool_id`);--> statement-breakpoint
CREATE TABLE `drying_sessions` (
	`id` integer PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`planned_minutes` integer,
	`temperature_c` integer,
	`method` text,
	`note` text,
	`quick` integer DEFAULT false NOT NULL,
	`started_by_member_id` integer,
	`ended_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "drying_sessions_key_len" CHECK(length("key") between 1 and 64),
	CONSTRAINT "drying_sessions_end_after_start" CHECK("ended_at" is null or "ended_at" >= "started_at"),
	CONSTRAINT "drying_sessions_planned_chk" CHECK("planned_minutes" is null or "planned_minutes" between 1 and 10080),
	CONSTRAINT "drying_sessions_temp_chk" CHECK("temperature_c" is null or "temperature_c" between 20 and 150),
	CONSTRAINT "drying_sessions_quick_chk" CHECK("quick" = 0 or "ended_at" = "started_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `drying_sessions_key_uq` ON `drying_sessions` (`key`);--> statement-breakpoint
CREATE INDEX `drying_sessions_started_idx` ON `drying_sessions` (`started_at`);--> statement-breakpoint
CREATE INDEX `drying_sessions_running_idx` ON `drying_sessions` (`ended_at`);