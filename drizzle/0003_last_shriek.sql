CREATE TABLE `household_invites` (
	`id` integer PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`display_name` text NOT NULL,
	`webauthn_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`created_by_member_id` integer,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`used_by_member_id` integer,
	`revoked_at` integer,
	FOREIGN KEY (`used_by_member_id`) REFERENCES `household_members`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "household_invites_display_name_chk" CHECK(length(trim("display_name")) between 1 and 40)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `household_invites_token_hash_uq` ON `household_invites` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `household_invites_webauthn_user_uq` ON `household_invites` (`webauthn_user_id`);--> statement-breakpoint
CREATE INDEX `household_invites_expires_at_idx` ON `household_invites` (`expires_at`);--> statement-breakpoint
CREATE TABLE `household_members` (
	`id` integer PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`login_name` text NOT NULL,
	`password_hash` text,
	`webauthn_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`created_by_member_id` integer,
	`last_seen_at` integer,
	`removed_at` integer,
	CONSTRAINT "household_members_display_name_chk" CHECK(length(trim("display_name")) between 1 and 40),
	CONSTRAINT "household_members_login_name_chk" CHECK(length("login_name") between 3 and 32 and "login_name" not glob '*[^a-z0-9]*')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `household_members_display_name_uq` ON `household_members` ("display_name" collate nocase) WHERE "removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `household_members_login_name_uq` ON `household_members` ("login_name" collate nocase) WHERE "removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `household_members_webauthn_user_uq` ON `household_members` (`webauthn_user_id`);--> statement-breakpoint
ALTER TABLE `known_devices` ADD `member_id` integer;--> statement-breakpoint
CREATE INDEX `known_devices_member_idx` ON `known_devices` (`member_id`);--> statement-breakpoint
ALTER TABLE `login_attempts` ADD `target` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `member_id` integer;--> statement-breakpoint
CREATE INDEX `sessions_member_idx` ON `sessions` (`member_id`);--> statement-breakpoint
ALTER TABLE `webauthn_credentials` ADD `member_id` integer;--> statement-breakpoint
CREATE INDEX `webauthn_credentials_member_idx` ON `webauthn_credentials` (`member_id`);--> statement-breakpoint
ALTER TABLE `purchases` ADD `created_by_member_id` integer;--> statement-breakpoint
ALTER TABLE `spools` ADD `created_by_member_id` integer;--> statement-breakpoint
ALTER TABLE `usage_events` ADD `created_by_member_id` integer;