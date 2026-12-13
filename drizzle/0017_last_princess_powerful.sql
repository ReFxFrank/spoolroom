ALTER TABLE `printer_sync_print_jobs` ADD `notified_at` integer;--> statement-breakpoint
CREATE INDEX `printer_sync_print_jobs_ended_idx` ON `printer_sync_print_jobs` (`ended_at`);