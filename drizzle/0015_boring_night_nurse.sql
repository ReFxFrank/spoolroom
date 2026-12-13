CREATE TABLE `name_translations` (
	`id` integer PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`english` text,
	`model` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "name_translations_attempts_chk" CHECK("attempts" >= 0),
	CONSTRAINT "name_translations_source_not_blank" CHECK(length(trim("source")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `name_translations_source_unique` ON `name_translations` (`source`);--> statement-breakpoint
CREATE INDEX `name_translations_due_idx` ON `name_translations` (`english`,`next_attempt_at`);