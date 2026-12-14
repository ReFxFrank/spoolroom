CREATE TABLE `print_queue_items` (
	`id` integer PRIMARY KEY NOT NULL,
	`model_key` text NOT NULL,
	`name` text NOT NULL,
	`count` integer DEFAULT 1 NOT NULL,
	`printed_by_hand` integer DEFAULT 0 NOT NULL,
	`auto_count` integer DEFAULT true NOT NULL,
	`note` text,
	`position` integer NOT NULL,
	`created_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "print_queue_items_key_chk" CHECK(length("model_key") between 1 and 300),
	CONSTRAINT "print_queue_items_name_chk" CHECK(length(trim("name")) between 1 and 300),
	CONSTRAINT "print_queue_items_count_chk" CHECK("count" between 1 and 9999),
	CONSTRAINT "print_queue_items_printed_chk" CHECK("printed_by_hand" between 0 and 9999),
	CONSTRAINT "print_queue_items_note_chk" CHECK("note" is null or length("note") <= 500)
);
--> statement-breakpoint
CREATE INDEX `print_queue_items_position_idx` ON `print_queue_items` (`position`);--> statement-breakpoint
CREATE INDEX `print_queue_items_model_idx` ON `print_queue_items` (`model_key`);