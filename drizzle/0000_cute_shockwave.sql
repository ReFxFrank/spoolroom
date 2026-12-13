CREATE TABLE `auth_challenges` (
	`id` text PRIMARY KEY NOT NULL,
	`challenge` text NOT NULL,
	`purpose` text NOT NULL,
	`ip` text NOT NULL,
	`ip_group` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `auth_challenges_expires_at_idx` ON `auth_challenges` (`expires_at`);--> statement-breakpoint
CREATE INDEX `auth_challenges_ip_expires_at_idx` ON `auth_challenges` (`ip`,`expires_at`);--> statement-breakpoint
CREATE INDEX `auth_challenges_ip_group_expires_at_idx` ON `auth_challenges` (`ip_group`,`expires_at`);--> statement-breakpoint
CREATE TABLE `known_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`user_agent` text
);
--> statement-breakpoint
CREATE INDEX `known_devices_expires_at_idx` ON `known_devices` (`expires_at`);--> statement-breakpoint
CREATE TABLE `login_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ip` text NOT NULL,
	`kind` text NOT NULL,
	`at` integer NOT NULL,
	`success` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `login_attempts_ip_at_idx` ON `login_attempts` (`ip`,`at`);--> statement-breakpoint
CREATE INDEX `login_attempts_at_idx` ON `login_attempts` (`at`);--> statement-breakpoint
CREATE TABLE `owner` (
	`id` integer PRIMARY KEY NOT NULL,
	`password_hash` text NOT NULL,
	`webauthn_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "owner_singleton" CHECK("owner"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`user_agent` text
);
--> statement-breakpoint
CREATE INDEX `sessions_expires_at_idx` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `webauthn_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`public_key` blob NOT NULL,
	`counter` integer DEFAULT 0 NOT NULL,
	`transports` text DEFAULT '[]' NOT NULL,
	`device_type` text NOT NULL,
	`backed_up` integer DEFAULT false NOT NULL,
	`nickname` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer
);
--> statement-breakpoint
CREATE TABLE `ams_units` (
	`id` integer PRIMARY KEY NOT NULL,
	`printer_id` integer NOT NULL,
	`unit_index` integer NOT NULL,
	`kind` text NOT NULL,
	`tray_count` integer NOT NULL,
	`name` text,
	`serial` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`printer_id`) REFERENCES `printers`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ams_units_kind_chk" CHECK("kind" in ('ams', 'ams2_pro', 'ams_lite', 'ams_ht', 'external')),
	CONSTRAINT "ams_units_unit_index_chk" CHECK("unit_index" >= 0),
	CONSTRAINT "ams_units_tray_count_chk" CHECK("tray_count" between 1 and 16)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ams_units_printer_unit_uq` ON `ams_units` (`printer_id`,`unit_index`);--> statement-breakpoint
CREATE UNIQUE INDEX `ams_units_id_printer_uq` ON `ams_units` (`id`,`printer_id`);--> statement-breakpoint
CREATE TABLE `app_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "app_settings_key_not_blank" CHECK(length(trim("key")) > 0),
	CONSTRAINT "app_settings_value_json" CHECK(json_valid("value"))
);
--> statement-breakpoint
CREATE TABLE `barcodes` (
	`id` integer PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`symbology` text NOT NULL,
	`product_id` integer NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`verified_at` integer,
	`first_seen_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`last_seen_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "barcodes_code_not_blank" CHECK(length(trim("code")) > 0),
	CONSTRAINT "barcodes_symbology_chk" CHECK("symbology" in ('ean13', 'upca', 'qr', 'code128', 'datamatrix', 'other')),
	CONSTRAINT "barcodes_source_chk" CHECK("source" in ('seeded-unverified', 'seeded', 'learned', 'manual'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `barcodes_symbology_code_uq` ON `barcodes` (`symbology`,`code`);--> statement-breakpoint
CREATE INDEX `barcodes_code_idx` ON `barcodes` (`code`);--> statement-breakpoint
CREATE INDEX `barcodes_product_idx` ON `barcodes` (`product_id`);--> statement-breakpoint
CREATE TABLE `brands` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text(120) NOT NULL,
	`website` text,
	`logo_path` text,
	`default_empty_spool_weight_g` real,
	`barcode_prefixes` text DEFAULT '[]' NOT NULL,
	`data_source` text DEFAULT 'manual' NOT NULL,
	`source_ref` text,
	`source_url` text,
	`notes` text,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "brands_name_not_blank" CHECK(length(trim("name")) > 0),
	CONSTRAINT "brands_data_source_chk" CHECK("data_source" in ('manual', 'bambu_seed', 'open_filament_db', 'spoolmandb', 'label_photo', 'order_import')),
	CONSTRAINT "brands_barcode_prefixes_json" CHECK(json_valid("barcode_prefixes") and json_type("barcode_prefixes") = 'array'),
	CONSTRAINT "brands_empty_spool_weight_chk" CHECK("default_empty_spool_weight_g" is null or "default_empty_spool_weight_g" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `brands_name_nocase_uq` ON `brands` ("name" collate nocase);--> statement-breakpoint
CREATE UNIQUE INDEX `brands_source_uq` ON `brands` (`data_source`,`source_ref`) WHERE "source_ref" is not null;--> statement-breakpoint
CREATE TABLE `locations` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`parent_id` integer,
	`printer_id` integer,
	`ams_unit_id` integer,
	`tray_index` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`notes` text,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`printer_id`) REFERENCES `printers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`ams_unit_id`) REFERENCES `ams_units`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`ams_unit_id`,`printer_id`) REFERENCES `ams_units`(`id`,`printer_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "locations_name_not_blank" CHECK(length(trim("name")) > 0),
	CONSTRAINT "locations_type_chk" CHECK("type" in ('shelf', 'dry_box', 'ams_slot', 'external_holder', 'other')),
	CONSTRAINT "locations_not_own_parent" CHECK("parent_id" is null or "parent_id" <> "id"),
	CONSTRAINT "locations_slot_pair_chk" CHECK(("ams_unit_id" is null) = ("tray_index" is null)),
	CONSTRAINT "locations_tray_index_chk" CHECK("tray_index" is null or "tray_index" >= 0),
	CONSTRAINT "locations_slot_printer_chk" CHECK("ams_unit_id" is null or "printer_id" is not null),
	CONSTRAINT "locations_ams_slot_requires_unit" CHECK("type" <> 'ams_slot' or "ams_unit_id" is not null),
	CONSTRAINT "locations_unit_only_for_slots" CHECK("ams_unit_id" is null or "type" in ('ams_slot', 'external_holder'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `locations_ams_tray_uq` ON `locations` (`ams_unit_id`,`tray_index`);--> statement-breakpoint
CREATE INDEX `locations_parent_idx` ON `locations` (`parent_id`);--> statement-breakpoint
CREATE INDEX `locations_printer_idx` ON `locations` (`printer_id`);--> statement-breakpoint
CREATE INDEX `locations_type_idx` ON `locations` (`type`);--> statement-breakpoint
CREATE TABLE `printers` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`model` text DEFAULT 'other' NOT NULL,
	`serial` text,
	`cloud_device_id` text,
	`notes` text,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "printers_name_not_blank" CHECK(length(trim("name")) > 0),
	CONSTRAINT "printers_model_not_blank" CHECK(length(trim("model")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `printers_serial_uq` ON `printers` (`serial`);--> statement-breakpoint
CREATE UNIQUE INDEX `printers_cloud_device_uq` ON `printers` (`cloud_device_id`);--> statement-breakpoint
CREATE TABLE `products` (
	`id` integer PRIMARY KEY NOT NULL,
	`brand_id` integer NOT NULL,
	`line` text,
	`material` text NOT NULL,
	`modifiers` text DEFAULT '[]' NOT NULL,
	`color_name` text NOT NULL,
	`color_hexes` text DEFAULT '[]' NOT NULL,
	`store_hex` text,
	`ams_hex` text,
	`bambu_color_code` text,
	`bambu_filament_id` text,
	`diameter_mm` real DEFAULT 1.75 NOT NULL,
	`net_weight_g` real NOT NULL,
	`format` text DEFAULT 'spool' NOT NULL,
	`empty_spool_weight_g` real,
	`density` real,
	`nozzle_temp_min_c` integer,
	`nozzle_temp_max_c` integer,
	`bed_temp_min_c` integer,
	`bed_temp_max_c` integer,
	`store_url` text,
	`default_price_cents` integer,
	`data_source` text DEFAULT 'manual' NOT NULL,
	`source_ref` text,
	`source_url` text,
	`locally_edited_at` integer,
	`notes` text,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`brand_id`) REFERENCES `brands`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "products_material_not_blank" CHECK(length(trim("material")) > 0),
	CONSTRAINT "products_color_name_not_blank" CHECK(length(trim("color_name")) > 0),
	CONSTRAINT "products_modifiers_json" CHECK(json_valid("modifiers") and json_type("modifiers") = 'array'),
	CONSTRAINT "products_color_hexes_json" CHECK(json_valid("color_hexes") and json_type("color_hexes") = 'array'),
	CONSTRAINT "products_store_hex_chk" CHECK("store_hex" is null or "store_hex" glob '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'),
	CONSTRAINT "products_ams_hex_chk" CHECK("ams_hex" is null or "ams_hex" glob '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]' or "ams_hex" glob '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'),
	CONSTRAINT "products_bambu_color_code_chk" CHECK("bambu_color_code" is null or "bambu_color_code" glob '[0-9][0-9][0-9][0-9][0-9]'),
	CONSTRAINT "products_format_chk" CHECK("format" in ('spool', 'refill', 'bulk')),
	CONSTRAINT "products_data_source_chk" CHECK("data_source" in ('manual', 'bambu_seed', 'open_filament_db', 'spoolmandb', 'label_photo', 'order_import')),
	CONSTRAINT "products_diameter_chk" CHECK("diameter_mm" > 0),
	CONSTRAINT "products_net_weight_chk" CHECK("net_weight_g" > 0),
	CONSTRAINT "products_empty_spool_weight_chk" CHECK("empty_spool_weight_g" is null or "empty_spool_weight_g" >= 0),
	CONSTRAINT "products_density_chk" CHECK("density" is null or "density" > 0),
	CONSTRAINT "products_default_price_chk" CHECK("default_price_cents" is null or "default_price_cents" >= 0),
	CONSTRAINT "products_nozzle_temp_chk" CHECK("nozzle_temp_min_c" is null or "nozzle_temp_max_c" is null or "nozzle_temp_min_c" <= "nozzle_temp_max_c"),
	CONSTRAINT "products_bed_temp_chk" CHECK("bed_temp_min_c" is null or "bed_temp_max_c" is null or "bed_temp_min_c" <= "bed_temp_max_c")
);
--> statement-breakpoint
CREATE INDEX `products_brand_idx` ON `products` (`brand_id`);--> statement-breakpoint
CREATE INDEX `products_material_idx` ON `products` (`material`);--> statement-breakpoint
CREATE INDEX `products_bambu_filament_idx` ON `products` (`bambu_filament_id`);--> statement-breakpoint
CREATE INDEX `products_bambu_color_code_idx` ON `products` (`bambu_color_code`);--> statement-breakpoint
CREATE INDEX `products_ams_hex_idx` ON `products` (`ams_hex`);--> statement-breakpoint
CREATE UNIQUE INDEX `products_source_uq` ON `products` (`data_source`,`source_ref`) WHERE "source_ref" is not null;--> statement-breakpoint
CREATE TABLE `purchases` (
	`id` integer PRIMARY KEY NOT NULL,
	`vendor` text NOT NULL,
	`order_number` text,
	`ordered_at` integer,
	`received_at` integer,
	`subtotal_cents` integer,
	`shipping_cents` integer DEFAULT 0 NOT NULL,
	`tax_cents` integer DEFAULT 0 NOT NULL,
	`discount_cents` integer DEFAULT 0 NOT NULL,
	`total_cents` integer,
	`currency` text(3) DEFAULT 'USD' NOT NULL,
	`attachment_path` text,
	`notes` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "purchases_vendor_not_blank" CHECK(length(trim("vendor")) > 0),
	CONSTRAINT "purchases_currency_chk" CHECK("currency" glob '[A-Z][A-Z][A-Z]'),
	CONSTRAINT "purchases_amounts_chk" CHECK(("subtotal_cents" is null or "subtotal_cents" >= 0)
        and "shipping_cents" >= 0 and "tax_cents" >= 0 and "discount_cents" >= 0
        and ("total_cents" is null or "total_cents" >= 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchases_vendor_order_uq` ON `purchases` (`vendor`,`order_number`) WHERE "order_number" is not null;--> statement-breakpoint
CREATE INDEX `purchases_ordered_at_idx` ON `purchases` (`ordered_at`);--> statement-breakpoint
CREATE TABLE `reorder_rules` (
	`id` integer PRIMARY KEY NOT NULL,
	`product_id` integer NOT NULL,
	`staple` integer DEFAULT true NOT NULL,
	`min_sealed` integer DEFAULT 1 NOT NULL,
	`notes` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "reorder_rules_min_sealed_chk" CHECK("min_sealed" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reorder_rules_product_uq` ON `reorder_rules` (`product_id`);--> statement-breakpoint
CREATE INDEX `reorder_rules_staple_idx` ON `reorder_rules` (`staple`);--> statement-breakpoint
CREATE TABLE `spools` (
	`id` integer PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`code` text NOT NULL,
	`product_id` integer NOT NULL,
	`status` text DEFAULT 'sealed' NOT NULL,
	`purchase_id` integer,
	`price_paid_cents` integer,
	`ordered_at` integer,
	`received_at` integer,
	`opened_at` integer,
	`emptied_at` integer,
	`archived_at` integer,
	`initial_net_g` real NOT NULL,
	`remaining_g` real NOT NULL,
	`remaining_source` text DEFAULT 'estimate' NOT NULL,
	`remaining_updated_at` integer,
	`location_id` integer,
	`last_slot_location_id` integer,
	`batch_number` text,
	`bambu_tray_uuid` text,
	`tag_uid` text,
	`dried_at` integer,
	`notes` text,
	`label_printed_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`purchase_id`) REFERENCES `purchases`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`last_slot_location_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "spools_seq_chk" CHECK("seq" >= 1),
	CONSTRAINT "spools_code_matches_seq" CHECK("code" = 'S-' || printf('%04d', "seq")),
	CONSTRAINT "spools_status_chk" CHECK("status" in ('ordered', 'sealed', 'open', 'loaded', 'empty', 'archived')),
	CONSTRAINT "spools_remaining_source_chk" CHECK("remaining_source" in ('weigh_in', 'ams', 'manual', 'estimate')),
	CONSTRAINT "spools_price_chk" CHECK("price_paid_cents" is null or "price_paid_cents" >= 0),
	CONSTRAINT "spools_initial_net_chk" CHECK("initial_net_g" > 0),
	CONSTRAINT "spools_remaining_chk" CHECK("remaining_g" >= 0),
	CONSTRAINT "spools_archived_has_date" CHECK("status" <> 'archived' or "archived_at" is not null),
	CONSTRAINT "spools_tray_uuid_chk" CHECK("bambu_tray_uuid" is null or (length("bambu_tray_uuid") > 0 and "bambu_tray_uuid" glob '*[^0]*'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `spools_seq_uq` ON `spools` (`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `spools_code_uq` ON `spools` (`code`);--> statement-breakpoint
CREATE UNIQUE INDEX `spools_bambu_tray_uuid_uq` ON `spools` (`bambu_tray_uuid`) WHERE "bambu_tray_uuid" is not null;--> statement-breakpoint
CREATE INDEX `spools_status_idx` ON `spools` (`status`);--> statement-breakpoint
CREATE INDEX `spools_product_status_idx` ON `spools` (`product_id`,`status`);--> statement-breakpoint
CREATE INDEX `spools_location_idx` ON `spools` (`location_id`);--> statement-breakpoint
CREATE INDEX `spools_last_slot_idx` ON `spools` (`last_slot_location_id`);--> statement-breakpoint
CREATE INDEX `spools_purchase_idx` ON `spools` (`purchase_id`);--> statement-breakpoint
CREATE INDEX `spools_tag_uid_idx` ON `spools` (`tag_uid`);--> statement-breakpoint
CREATE INDEX `spools_unlabeled_idx` ON `spools` (`label_printed_at`);--> statement-breakpoint
CREATE TABLE `usage_events` (
	`id` integer PRIMARY KEY NOT NULL,
	`spool_id` integer NOT NULL,
	`occurred_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`kind` text NOT NULL,
	`grams_delta` real,
	`remaining_g` real,
	`gross_g` real,
	`ams_percent` integer,
	`note` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`spool_id`) REFERENCES `spools`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "usage_events_kind_chk" CHECK("kind" in ('weigh_in', 'ams_sync', 'manual', 'initial')),
	CONSTRAINT "usage_events_has_amount" CHECK("grams_delta" is not null or "remaining_g" is not null),
	CONSTRAINT "usage_events_weigh_in_gross" CHECK("kind" <> 'weigh_in' or "gross_g" is not null),
	CONSTRAINT "usage_events_ams_percent_present" CHECK("kind" <> 'ams_sync' or "ams_percent" is not null),
	CONSTRAINT "usage_events_ams_percent_range" CHECK("ams_percent" is null or "ams_percent" between 0 and 100),
	CONSTRAINT "usage_events_remaining_chk" CHECK("remaining_g" is null or "remaining_g" >= 0),
	CONSTRAINT "usage_events_gross_chk" CHECK("gross_g" is null or "gross_g" >= 0)
);
--> statement-breakpoint
CREATE INDEX `usage_events_spool_time_idx` ON `usage_events` (`spool_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `usage_events_time_idx` ON `usage_events` (`occurred_at`);