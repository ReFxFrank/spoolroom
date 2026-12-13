CREATE TABLE `accessory_catalog_items` (
	`id` integer PRIMARY KEY NOT NULL,
	`ref` text NOT NULL,
	`kind` text NOT NULL,
	`brand` text NOT NULL,
	`line` text NOT NULL,
	`variant` text,
	`plate_surface` text,
	`plate_type` text,
	`nozzle_diameter_mm` real,
	`nozzle_material` text,
	`high_flow` integer DEFAULT 0 NOT NULL,
	`fits_models` text DEFAULT '[]' NOT NULL,
	`size_label` text,
	`source_url` text NOT NULL,
	`variant_ref` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`stale_at` integer,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "accessory_catalog_items_kind_chk" CHECK("kind" in ('hotend', 'build_plate')),
	CONSTRAINT "accessory_catalog_items_surface_chk" CHECK("plate_surface" is null or "plate_surface" in ('textured_pei', 'dual_texture_pei', 'textured_smooth_pei', 'smooth_pei', 'cool_plate', 'supertack', 'cryogrip', 'engineering', 'pex', 'carbon_fiber', 'other')),
	CONSTRAINT "accessory_catalog_items_plate_type_chk" CHECK("plate_type" is null or "plate_type" in ('textured_pei', 'smooth_pei', 'cool_plate', 'engineering_plate', 'other')),
	CONSTRAINT "accessory_catalog_items_material_chk" CHECK("nozzle_material" is null or "nozzle_material" in ('stainless_steel', 'hardened_steel', 'other')),
	CONSTRAINT "accessory_catalog_items_source_chk" CHECK("source_url" like 'https://%' and length("source_url") <= 2048),
	CONSTRAINT "accessory_catalog_items_fits_json" CHECK(json_valid("fits_models") and json_type("fits_models") = 'array'),
	CONSTRAINT "accessory_catalog_items_high_flow_chk" CHECK("high_flow" in (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accessory_catalog_items_ref_uq` ON `accessory_catalog_items` (`ref`);--> statement-breakpoint
CREATE INDEX `accessory_catalog_items_kind_idx` ON `accessory_catalog_items` (`kind`,`brand`);--> statement-breakpoint
CREATE TABLE `item_pictures` (
	`id` integer PRIMARY KEY NOT NULL,
	`product_id` integer,
	`accessory_id` integer,
	`catalog_ref` text,
	`source` text NOT NULL,
	`own_kind` text,
	`page_url` text,
	`image_url` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`file_key` text,
	`width` integer,
	`height` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`last_error` text,
	`fetched_at` integer,
	`created_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`accessory_id`) REFERENCES `accessories`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "item_pictures_one_subject" CHECK((("product_id" is not null) + ("accessory_id" is not null) + ("catalog_ref" is not null)) = 1),
	CONSTRAINT "item_pictures_source_chk" CHECK("source" in ('official', 'own')),
	CONSTRAINT "item_pictures_status_chk" CHECK("status" in ('pending', 'ready', 'failed', 'none')),
	CONSTRAINT "item_pictures_own_kind_chk" CHECK(("source" = 'own' and "own_kind" is not null and "own_kind" in ('upload', 'link')) or ("source" = 'official' and "own_kind" is null)),
	CONSTRAINT "item_pictures_file_key_chk" CHECK("file_key" is null or (length("file_key") = 32 and "file_key" not glob '*[^0-9a-f]*')),
	CONSTRAINT "item_pictures_ready_chk" CHECK("status" <> 'ready' or "file_key" is not null),
	CONSTRAINT "item_pictures_page_url_chk" CHECK("page_url" is null or "page_url" like 'https://%' and length("page_url") <= 2048),
	CONSTRAINT "item_pictures_image_url_chk" CHECK("image_url" is null or "image_url" like 'https://%' and length("image_url") <= 2048),
	CONSTRAINT "item_pictures_error_chk" CHECK("last_error" is null or length("last_error") <= 300)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `item_pictures_product_uq` ON `item_pictures` (`product_id`,`source`) WHERE "product_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `item_pictures_accessory_uq` ON `item_pictures` (`accessory_id`,`source`) WHERE "accessory_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `item_pictures_catalog_uq` ON `item_pictures` (`catalog_ref`,`source`) WHERE "catalog_ref" is not null;--> statement-breakpoint
CREATE INDEX `item_pictures_queue_idx` ON `item_pictures` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `item_pictures_file_idx` ON `item_pictures` (`file_key`);--> statement-breakpoint
ALTER TABLE `accessories` ADD `catalog_ref` text;