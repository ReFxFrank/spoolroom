CREATE TABLE `alert_reads` (
	`id` integer PRIMARY KEY NOT NULL,
	`alert_id` integer NOT NULL,
	`member_id` integer,
	`read_at` integer NOT NULL,
	FOREIGN KEY (`alert_id`) REFERENCES `alerts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alert_reads_member_uq` ON `alert_reads` (`alert_id`,`member_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `alert_reads_owner_uq` ON `alert_reads` (`alert_id`) WHERE "member_id" is null;--> statement-breakpoint
CREATE INDEX `alert_reads_member_idx` ON `alert_reads` (`member_id`);