CREATE TABLE `staple_groups` (
	`id` integer PRIMARY KEY NOT NULL,
	`type_key` text NOT NULL,
	`type_label` text NOT NULL,
	`color_key` text NOT NULL,
	`color_label` text NOT NULL,
	`min_sealed` integer DEFAULT 1 NOT NULL,
	`min_grams` real,
	`notes` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "staple_groups_min_sealed_chk" CHECK("min_sealed" between 0 and 100),
	CONSTRAINT "staple_groups_min_grams_chk" CHECK("min_grams" is null or ("min_grams" >= 1 and "min_grams" <= 100000)),
	CONSTRAINT "staple_groups_keys_chk" CHECK(length("type_key") between 1 and 200 and length("color_key") between 1 and 200)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `staple_groups_type_color_uq` ON `staple_groups` (`type_key`,`color_key`);