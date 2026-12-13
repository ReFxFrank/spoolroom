PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_alerts` (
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
	CONSTRAINT "alerts_kind_chk" CHECK("kind" in ('low_stock', 'accessory_low', 'sync_token_expired', 'sync_token_expiring', 'sync_down', 'label_photo_cap', 'drying_done')),
	CONSTRAINT "alerts_severity_chk" CHECK("severity" in ('info', 'warning', 'error')),
	CONSTRAINT "alerts_push_status_chk" CHECK("push_status" in ('pending', 'sent', 'failed', 'skipped')),
	CONSTRAINT "alerts_discord_status_chk" CHECK("discord_status" in ('pending', 'sent', 'failed', 'skipped')),
	CONSTRAINT "alerts_subject_chk" CHECK(length("subject_key") between 1 and 120)
);
--> statement-breakpoint
INSERT INTO `__new_alerts`("id", "kind", "subject_key", "severity", "title", "body", "href", "opened_at", "cleared_at", "read_at", "dismissed_at", "push_status", "push_detail", "push_at", "discord_status", "discord_detail", "discord_at") SELECT "id", "kind", "subject_key", "severity", "title", "body", "href", "opened_at", "cleared_at", "read_at", "dismissed_at", "push_status", "push_detail", "push_at", "discord_status", "discord_detail", "discord_at" FROM `alerts`;--> statement-breakpoint
DROP TABLE `alerts`;--> statement-breakpoint
ALTER TABLE `__new_alerts` RENAME TO `alerts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `alerts_open_subject_uq` ON `alerts` (`subject_key`) WHERE "cleared_at" is null;--> statement-breakpoint
CREATE INDEX `alerts_opened_idx` ON `alerts` (`opened_at`);--> statement-breakpoint
CREATE INDEX `alerts_cleared_idx` ON `alerts` (`cleared_at`);