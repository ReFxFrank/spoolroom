CREATE TABLE `ha_tokens` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`last_ip` text,
	`revoked_at` integer,
	CONSTRAINT "ha_tokens_name_chk" CHECK(length(trim("name")) between 1 and 60),
	CONSTRAINT "ha_tokens_token_hash_chk" CHECK(length("token_hash") = 64 and "token_hash" not glob '*[^0-9a-f]*')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ha_tokens_token_hash_uq` ON `ha_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `ha_tokens_revoked_idx` ON `ha_tokens` (`revoked_at`);