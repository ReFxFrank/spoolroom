CREATE TABLE `owner_recoveries` (
	`id` integer PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`revoked_at` integer,
	`passkeys_removed` integer,
	CONSTRAINT "owner_recoveries_token_hash_chk" CHECK(length("token_hash") = 64 and "token_hash" not glob '*[^0-9a-f]*'),
	CONSTRAINT "owner_recoveries_expiry_chk" CHECK("expires_at" > "created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `owner_recoveries_token_hash_uq` ON `owner_recoveries` (`token_hash`);--> statement-breakpoint
CREATE INDEX `owner_recoveries_used_at_idx` ON `owner_recoveries` (`used_at`);