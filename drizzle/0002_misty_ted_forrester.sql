CREATE TABLE `label_photo_calls` (
	`id` integer PRIMARY KEY NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`est_cost_cents` real DEFAULT 0 NOT NULL,
	`outcome` text NOT NULL,
	`error_code` text,
	CONSTRAINT "label_photo_calls_outcome_chk" CHECK("outcome" in ('ok', 'refusal', 'error', 'max_tokens', 'over_cap')),
	CONSTRAINT "label_photo_calls_tokens_chk" CHECK("input_tokens" >= 0 and "output_tokens" >= 0),
	CONSTRAINT "label_photo_calls_cost_chk" CHECK("est_cost_cents" >= 0),
	CONSTRAINT "label_photo_calls_model_not_blank" CHECK(length(trim("model")) > 0)
);
--> statement-breakpoint
CREATE INDEX `label_photo_calls_created_idx` ON `label_photo_calls` (`created_at`);