CREATE TABLE `accessories` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`label` text,
	`nozzle_diameter_mm` real,
	`nozzle_material` text,
	`plate_type` text,
	`fits_models` text DEFAULT '[]' NOT NULL,
	`location_id` integer,
	`installed_printer_id` integer,
	`start_hours` real DEFAULT 0 NOT NULL,
	`notes` text,
	`archived_at` integer,
	`created_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`installed_printer_id`) REFERENCES `printers`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "accessories_kind_chk" CHECK("kind" in ('hotend', 'build_plate')),
	CONSTRAINT "accessories_hotend_chk" CHECK("kind" <> 'hotend' or ("nozzle_diameter_mm" is not null and "nozzle_material" is not null and "nozzle_diameter_mm" in (0.2, 0.4, 0.6, 0.8) and "nozzle_material" in ('stainless_steel', 'hardened_steel', 'other') and "plate_type" is null)),
	CONSTRAINT "accessories_plate_chk" CHECK("kind" <> 'build_plate' or ("plate_type" is not null and "plate_type" in ('textured_pei', 'smooth_pei', 'cool_plate', 'engineering_plate', 'other') and "nozzle_diameter_mm" is null and "nozzle_material" is null)),
	CONSTRAINT "accessories_label_chk" CHECK("label" is null or length(trim("label")) between 1 and 80),
	CONSTRAINT "accessories_fits_json" CHECK(json_valid("fits_models") and json_type("fits_models") = 'array'),
	CONSTRAINT "accessories_start_hours_chk" CHECK("start_hours" >= 0 and "start_hours" <= 100000),
	CONSTRAINT "accessories_installed_or_stored" CHECK("installed_printer_id" is null or "location_id" is null),
	CONSTRAINT "accessories_archived_not_installed" CHECK("archived_at" is null or "installed_printer_id" is null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accessories_installed_uq` ON `accessories` (`installed_printer_id`,`kind`) WHERE "installed_printer_id" is not null;--> statement-breakpoint
CREATE INDEX `accessories_kind_idx` ON `accessories` (`kind`,`archived_at`);--> statement-breakpoint
CREATE INDEX `accessories_location_idx` ON `accessories` (`location_id`);--> statement-breakpoint
CREATE TABLE `accessory_installs` (
	`id` integer PRIMARY KEY NOT NULL,
	`accessory_id` integer NOT NULL,
	`printer_id` integer NOT NULL,
	`installed_at` integer NOT NULL,
	`removed_at` integer,
	`installed_by_member_id` integer,
	`removed_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`accessory_id`) REFERENCES `accessories`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`printer_id`) REFERENCES `printers`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "accessory_installs_period_chk" CHECK("removed_at" is null or "removed_at" >= "installed_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accessory_installs_open_uq` ON `accessory_installs` (`accessory_id`) WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX `accessory_installs_accessory_idx` ON `accessory_installs` (`accessory_id`,`installed_at`);--> statement-breakpoint
CREATE INDEX `accessory_installs_printer_idx` ON `accessory_installs` (`printer_id`,`installed_at`);--> statement-breakpoint
CREATE TABLE `accessory_stock_rules` (
	`id` integer PRIMARY KEY NOT NULL,
	`spec_key` text NOT NULL,
	`kind` text NOT NULL,
	`nozzle_diameter_mm` real,
	`nozzle_material` text,
	`plate_type` text,
	`min_in_stock` integer DEFAULT 1 NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	CONSTRAINT "accessory_stock_rules_kind_chk" CHECK("kind" in ('hotend', 'build_plate')),
	CONSTRAINT "accessory_stock_rules_min_chk" CHECK("min_in_stock" between 0 and 999),
	CONSTRAINT "accessory_stock_rules_spec_chk" CHECK(length("spec_key") between 3 and 80)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accessory_stock_rules_spec_uq` ON `accessory_stock_rules` (`spec_key`);--> statement-breakpoint
CREATE TABLE `maintenance_log` (
	`id` integer PRIMARY KEY NOT NULL,
	`task_id` integer,
	`printer_id` integer,
	`accessory_id` integer,
	`title` text NOT NULL,
	`done_at` integer NOT NULL,
	`hours_since_last` real,
	`note` text,
	`created_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `maintenance_tasks`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`printer_id`) REFERENCES `printers`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`accessory_id`) REFERENCES `accessories`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "maintenance_log_title_chk" CHECK(length(trim("title")) between 1 and 120),
	CONSTRAINT "maintenance_log_hours_chk" CHECK("hours_since_last" is null or "hours_since_last" >= 0 and "hours_since_last" <= 100000)
);
--> statement-breakpoint
CREATE INDEX `maintenance_log_task_idx` ON `maintenance_log` (`task_id`,`done_at`);--> statement-breakpoint
CREATE INDEX `maintenance_log_done_idx` ON `maintenance_log` (`done_at`);--> statement-breakpoint
CREATE TABLE `maintenance_tasks` (
	`id` integer PRIMARY KEY NOT NULL,
	`printer_id` integer,
	`accessory_id` integer,
	`title` text NOT NULL,
	`interval_hours` real NOT NULL,
	`hours_at_baseline` real DEFAULT 0 NOT NULL,
	`baseline_at` integer NOT NULL,
	`source` text DEFAULT 'custom' NOT NULL,
	`suggestion_key` text,
	`notes` text,
	`archived_at` integer,
	`created_by_member_id` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`printer_id`) REFERENCES `printers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`accessory_id`) REFERENCES `accessories`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "maintenance_tasks_one_target" CHECK(("printer_id" is null) <> ("accessory_id" is null)),
	CONSTRAINT "maintenance_tasks_title_chk" CHECK(length(trim("title")) between 1 and 120),
	CONSTRAINT "maintenance_tasks_interval_chk" CHECK("interval_hours" > 0 and "interval_hours" <= 100000),
	CONSTRAINT "maintenance_tasks_baseline_chk" CHECK("hours_at_baseline" >= 0 and "hours_at_baseline" <= 100000),
	CONSTRAINT "maintenance_tasks_source_chk" CHECK("source" in ('suggested', 'custom'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `maintenance_tasks_suggestion_uq` ON `maintenance_tasks` (`printer_id`,`suggestion_key`) WHERE "printer_id" is not null and "suggestion_key" is not null;--> statement-breakpoint
CREATE INDEX `maintenance_tasks_printer_idx` ON `maintenance_tasks` (`printer_id`);--> statement-breakpoint
CREATE INDEX `maintenance_tasks_accessory_idx` ON `maintenance_tasks` (`accessory_id`);--> statement-breakpoint
CREATE TABLE `printer_maintenance` (
	`printer_id` integer PRIMARY KEY NOT NULL,
	`start_hours` real DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`printer_id`) REFERENCES `printers`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "printer_maintenance_start_hours_chk" CHECK("start_hours" >= 0 and "start_hours" <= 100000)
);
--> statement-breakpoint
CREATE TABLE `printer_nozzle_reports` (
	`serial` text NOT NULL,
	`extruder` integer NOT NULL,
	`diameter_mm` real,
	`material` text,
	`raw_type` text,
	`reported_at` integer NOT NULL,
	`dismissed_signature` text,
	PRIMARY KEY(`serial`, `extruder`),
	CONSTRAINT "printer_nozzle_reports_extruder_chk" CHECK("extruder" between 0 and 15),
	CONSTRAINT "printer_nozzle_reports_material_chk" CHECK("material" is null or "material" in ('stainless_steel', 'hardened_steel', 'other')),
	CONSTRAINT "printer_nozzle_reports_diameter_chk" CHECK("diameter_mm" is null or ("diameter_mm" > 0 and "diameter_mm" < 5)),
	CONSTRAINT "printer_nozzle_reports_raw_type_chk" CHECK("raw_type" is null or length("raw_type") <= 40)
);
