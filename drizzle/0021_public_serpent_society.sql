CREATE TABLE `project_prints` (
	`id` integer PRIMARY KEY NOT NULL,
	`project_id` integer NOT NULL,
	`print_job_id` integer NOT NULL,
	`added_at` integer NOT NULL,
	`added_by_member_id` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`print_job_id`) REFERENCES `printer_sync_print_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_prints_job_uq` ON `project_prints` (`print_job_id`);--> statement-breakpoint
CREATE INDEX `project_prints_project_idx` ON `project_prints` (`project_id`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`note` text,
	`status` text DEFAULT 'active' NOT NULL,
	`done_at` integer,
	`created_by_member_id` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "projects_name_chk" CHECK(length(trim("name")) between 1 and 80),
	CONSTRAINT "projects_note_chk" CHECK("note" is null or length("note") <= 1000),
	CONSTRAINT "projects_status_chk" CHECK("status" in ('active', 'done')),
	CONSTRAINT "projects_done_chk" CHECK(("status" = 'done') = ("done_at" is not null))
);
--> statement-breakpoint
CREATE INDEX `projects_status_idx` ON `projects` (`status`);