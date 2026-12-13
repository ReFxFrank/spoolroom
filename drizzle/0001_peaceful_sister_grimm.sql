CREATE TABLE `catalog_gtins` (
	`id` integer PRIMARY KEY NOT NULL,
	`gtin` text NOT NULL,
	`catalog_item_id` integer NOT NULL,
	`format` text,
	`format_conflict` integer DEFAULT false NOT NULL,
	`net_weight_g` real,
	`empty_spool_weight_g` real,
	`source` text NOT NULL,
	FOREIGN KEY (`catalog_item_id`) REFERENCES `catalog_items`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "catalog_gtins_gtin_digits" CHECK(length("gtin") between 8 and 14 and "gtin" not glob '*[^0-9]*'),
	CONSTRAINT "catalog_gtins_format_chk" CHECK("format" is null or "format" in ('spool', 'refill')),
	CONSTRAINT "catalog_gtins_format_conflict_chk" CHECK("format_conflict" in (0, 1) and ("format_conflict" = 0 or "format" is null)),
	CONSTRAINT "catalog_gtins_source_chk" CHECK("source" in ('bambustudio', 'ofd', 'spoolmandb'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_gtins_gtin_item_uq` ON `catalog_gtins` (`gtin`,`catalog_item_id`);--> statement-breakpoint
CREATE INDEX `catalog_gtins_gtin_idx` ON `catalog_gtins` (`gtin`);--> statement-breakpoint
CREATE INDEX `catalog_gtins_item_idx` ON `catalog_gtins` (`catalog_item_id`);--> statement-breakpoint
CREATE TABLE `catalog_items` (
	`id` integer PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`source_ref` text NOT NULL,
	`brand_name` text NOT NULL,
	`brand_key` text NOT NULL,
	`line` text,
	`material` text NOT NULL,
	`color_name` text NOT NULL,
	`hexes` text DEFAULT '[]' NOT NULL,
	`hex` text,
	`maker_code` text,
	`bambu_filament_id` text,
	`color_type` text,
	`diameter_mm` real,
	`density` real,
	`nozzle_temp_min_c` integer,
	`nozzle_temp_max_c` integer,
	`bed_temp_min_c` integer,
	`bed_temp_max_c` integer,
	`empty_spool_weight_g` real,
	`default_net_weight_g` real,
	`source_url` text,
	`search_text` text NOT NULL,
	`stale_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "catalog_items_source_chk" CHECK("source" in ('bambustudio', 'ofd', 'spoolmandb')),
	CONSTRAINT "catalog_items_source_ref_not_blank" CHECK(length(trim("source_ref")) > 0),
	CONSTRAINT "catalog_items_brand_not_blank" CHECK(length(trim("brand_name")) > 0),
	CONSTRAINT "catalog_items_material_not_blank" CHECK(length(trim("material")) > 0),
	CONSTRAINT "catalog_items_color_not_blank" CHECK(length(trim("color_name")) > 0),
	CONSTRAINT "catalog_items_hexes_json" CHECK(json_valid("hexes") and json_type("hexes") = 'array'),
	CONSTRAINT "catalog_items_hex_chk" CHECK("hex" is null or "hex" glob '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]' or "hex" glob '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_items_source_ref_uq` ON `catalog_items` (`source`,`source_ref`);--> statement-breakpoint
CREATE INDEX `catalog_items_brand_idx` ON `catalog_items` (`brand_key`,`material`,`line`);--> statement-breakpoint
CREATE INDEX `catalog_items_maker_code_idx` ON `catalog_items` (`maker_code`);--> statement-breakpoint
CREATE INDEX `catalog_items_hex_idx` ON `catalog_items` (`hex`);--> statement-breakpoint
CREATE TABLE `catalog_sources` (
	`source` text PRIMARY KEY NOT NULL,
	`version` text,
	`etag` text,
	`last_modified` text,
	`fetched_at` integer,
	`imported_at` integer,
	`checked_at` integer,
	`item_count` integer DEFAULT 0 NOT NULL,
	`gtin_count` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "catalog_sources_source_chk" CHECK("source" in ('bambustudio', 'ofd', 'spoolmandb')),
	CONSTRAINT "catalog_sources_counts_chk" CHECK("item_count" >= 0 and "gtin_count" >= 0)
);
