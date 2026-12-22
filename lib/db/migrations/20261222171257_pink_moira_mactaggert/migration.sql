CREATE TABLE `fx_rates` (
	`date` text PRIMARY KEY,
	`rate` text NOT NULL,
	`source` text DEFAULT 'auto' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD `currency` text DEFAULT 'INR' NOT NULL;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `fx_rate` text;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `usd_price` text;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `usd_amount` integer;--> statement-breakpoint
ALTER TABLE `investment_transactions` ADD `usd_fees` integer;--> statement-breakpoint
ALTER TABLE `transactions` ADD `to_amount` integer;--> statement-breakpoint
ALTER TABLE `transactions` ADD `fx_rate` text;--> statement-breakpoint
INSERT OR IGNORE INTO `fx_rates` (`date`, `rate`) SELECT `date`, `fx_rate` FROM `prices` WHERE `fx_rate` IS NOT NULL GROUP BY `date`;