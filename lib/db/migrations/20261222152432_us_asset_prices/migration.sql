ALTER TABLE `assets` ADD `currency` text DEFAULT 'INR' NOT NULL;--> statement-breakpoint
ALTER TABLE `prices` ADD `fx_rate` text;