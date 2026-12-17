CREATE TABLE `broker_sync_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`account_key` text NOT NULL,
	`profile_id` integer NOT NULL,
	`broker` text DEFAULT 'dhan' NOT NULL,
	`mode` text NOT NULL,
	`from_date` text NOT NULL,
	`to_date` text NOT NULL,
	`last_synced_date` text,
	`imported_count` integer DEFAULT 0 NOT NULL,
	`updated_count` integer DEFAULT 0 NOT NULL,
	`skipped_count` integer DEFAULT 0 NOT NULL,
	`assets_created_count` integer DEFAULT 0 NOT NULL,
	`warnings_json` text,
	`status` text NOT NULL,
	`error_message` text,
	`ran_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_broker_sync_runs_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `source` text;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `external_id` text;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `sync_status` text;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `product_type` text;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `exchange_segment` text;--> statement-breakpoint
CREATE INDEX `broker_sync_runs_account_ran` ON `broker_sync_runs` (`account_key`,`ran_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `investment_tx_profile_source_ext_idx` ON `investment_transactions` (`profile_id`,`source`,`external_id`);