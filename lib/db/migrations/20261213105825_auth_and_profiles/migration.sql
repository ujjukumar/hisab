CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL UNIQUE,
	`display_name` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`avatar_color` text NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL,
	`archived` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `profile_members` (
	`profile_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`role` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `profile_members_pk` PRIMARY KEY(`profile_id`, `user_id`),
	CONSTRAINT `fk_profile_members_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_profile_members_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `profile_members_user` ON `profile_members` (`user_id`);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`active_profile_id` integer,
	`expires_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`user_agent` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_sessions_active_profile_id_profiles_id_fk` FOREIGN KEY (`active_profile_id`) REFERENCES `profiles`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`user_id`);
--> statement-breakpoint
CREATE INDEX `sessions_expires` ON `sessions` (`expires_at`);
--> statement-breakpoint
CREATE TABLE `profile_settings` (
	`profile_id` integer NOT NULL,
	`key` text NOT NULL,
	`value` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `profile_settings_pk` PRIMARY KEY(`profile_id`, `key`),
	CONSTRAINT `fk_profile_settings_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `profiles` (`id`, `name`, `avatar_color`, `is_default`) VALUES (1, 'Primary', 'c1', 1);
--> statement-breakpoint
INSERT INTO `profile_settings` (`profile_id`, `key`, `value`, `created_at`, `updated_at`)
SELECT 1, `key`, `value`, `created_at`, `updated_at`
FROM `settings`
WHERE `key` IN ('financial_year_start_month', 'default_fd_compounding');
--> statement-breakpoint
CREATE TABLE `__new_accounts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`opening_balance` integer DEFAULT 0 NOT NULL,
	`opening_date` text NOT NULL,
	`note` text,
	`due_day` integer,
	`archived` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_accounts_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`),
	CONSTRAINT `accounts_profile_name` UNIQUE(`profile_id`, `name`)
);
--> statement-breakpoint
INSERT INTO `__new_accounts` (`id`, `profile_id`, `name`, `type`, `opening_balance`, `opening_date`, `note`, `due_day`, `archived`, `sort_order`, `created_at`, `updated_at`)
SELECT `id`, 1, `name`, `type`, `opening_balance`, `opening_date`, `note`, `due_day`, `archived`, `sort_order`, `created_at`, `updated_at` FROM `accounts`;
--> statement-breakpoint
DROP TABLE `accounts`;
--> statement-breakpoint
ALTER TABLE `__new_accounts` RENAME TO `accounts`;
--> statement-breakpoint
CREATE INDEX `accounts_profile` ON `accounts` (`profile_id`);
--> statement-breakpoint
CREATE TABLE `__new_categories` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`color` text NOT NULL,
	`archived` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_categories_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`),
	CONSTRAINT `categories_profile_name_kind` UNIQUE(`profile_id`, `name`, `kind`)
);
--> statement-breakpoint
INSERT INTO `__new_categories` (`id`, `profile_id`, `name`, `kind`, `color`, `archived`, `sort_order`, `created_at`, `updated_at`)
SELECT `id`, 1, `name`, `kind`, `color`, `archived`, `sort_order`, `created_at`, `updated_at` FROM `categories`;
--> statement-breakpoint
DROP TABLE `categories`;
--> statement-breakpoint
ALTER TABLE `__new_categories` RENAME TO `categories`;
--> statement-breakpoint
CREATE INDEX `categories_profile` ON `categories` (`profile_id`);
--> statement-breakpoint
CREATE TABLE `__new_assets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`asset_class` text NOT NULL,
	`valuation` text NOT NULL,
	`symbol` text,
	`nav_start_date` text,
	`account_ref` text,
	`interest_rate` text,
	`compounding` text,
	`start_date` text,
	`maturity_date` text,
	`note` text,
	`archived` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_assets_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`)
);
--> statement-breakpoint
INSERT INTO `__new_assets` (`id`, `profile_id`, `name`, `type`, `asset_class`, `valuation`, `symbol`, `nav_start_date`, `account_ref`, `interest_rate`, `compounding`, `start_date`, `maturity_date`, `note`, `archived`, `created_at`, `updated_at`)
SELECT `id`, 1, `name`, `type`, `asset_class`, `valuation`, `symbol`, `nav_start_date`, `account_ref`, `interest_rate`, `compounding`, `start_date`, `maturity_date`, `note`, `archived`, `created_at`, `updated_at` FROM `assets`;
--> statement-breakpoint
DROP TABLE `assets`;
--> statement-breakpoint
ALTER TABLE `__new_assets` RENAME TO `assets`;
--> statement-breakpoint
CREATE INDEX `assets_profile` ON `assets` (`profile_id`);
--> statement-breakpoint
CREATE TABLE `__new_budgets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`category_id` integer NOT NULL,
	`start_month` text NOT NULL,
	`amount` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_budgets_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`),
	CONSTRAINT `fk_budgets_category_id_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`)
);
--> statement-breakpoint
INSERT INTO `__new_budgets` (`id`, `profile_id`, `category_id`, `start_month`, `amount`, `created_at`, `updated_at`)
SELECT `id`, 1, `category_id`, `start_month`, `amount`, `created_at`, `updated_at` FROM `budgets`;
--> statement-breakpoint
DROP TABLE `budgets`;
--> statement-breakpoint
ALTER TABLE `__new_budgets` RENAME TO `budgets`;
--> statement-breakpoint
CREATE UNIQUE INDEX `budgets_category_month` ON `budgets` (`category_id`, `start_month`);
--> statement-breakpoint
CREATE INDEX `budgets_profile_month` ON `budgets` (`profile_id`, `start_month`);
--> statement-breakpoint
CREATE TABLE `__new_investment_transactions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`asset_id` integer NOT NULL,
	`date` text NOT NULL,
	`action` text NOT NULL,
	`units` text,
	`price` text,
	`sell_price` text,
	`amount` integer,
	`fees` integer DEFAULT 0 NOT NULL,
	`split_from` integer,
	`split_to` integer,
	`note` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_investment_transactions_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`),
	CONSTRAINT `fk_investment_transactions_asset_id_assets_id_fk` FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`)
);
--> statement-breakpoint
INSERT INTO `__new_investment_transactions` (`id`, `profile_id`, `asset_id`, `date`, `action`, `units`, `price`, `sell_price`, `amount`, `fees`, `split_from`, `split_to`, `note`, `created_at`, `updated_at`)
SELECT `id`, 1, `asset_id`, `date`, `action`, `units`, `price`, `sell_price`, `amount`, `fees`, `split_from`, `split_to`, `note`, `created_at`, `updated_at` FROM `investment_transactions`;
--> statement-breakpoint
DROP TABLE `investment_transactions`;
--> statement-breakpoint
ALTER TABLE `__new_investment_transactions` RENAME TO `investment_transactions`;
--> statement-breakpoint
CREATE INDEX `investment_transactions_asset_date` ON `investment_transactions` (`asset_id`, `date`);
--> statement-breakpoint
CREATE INDEX `investment_transactions_profile_date` ON `investment_transactions` (`profile_id`, `date`);
--> statement-breakpoint
CREATE TABLE `__new_transactions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` integer NOT NULL,
	`date` text NOT NULL,
	`type` text NOT NULL,
	`amount` integer NOT NULL,
	`account_id` integer,
	`to_account_id` integer,
	`category_id` integer,
	`description` text NOT NULL,
	`note` text,
	`investment_txn_id` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_transactions_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`),
	CONSTRAINT `fk_transactions_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`),
	CONSTRAINT `fk_transactions_to_account_id_accounts_id_fk` FOREIGN KEY (`to_account_id`) REFERENCES `accounts`(`id`),
	CONSTRAINT `fk_transactions_category_id_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`),
	CONSTRAINT `fk_transactions_investment_txn_id_investment_transactions_id_fk` FOREIGN KEY (`investment_txn_id`) REFERENCES `investment_transactions`(`id`) ON DELETE CASCADE,
	CONSTRAINT `transactions_amount_positive` CHECK(`amount` > 0),
	CONSTRAINT `transactions_shape` CHECK((
        (`type` IN ('income','expense')
          AND `account_id` IS NOT NULL
          AND `category_id` IS NOT NULL
          AND `to_account_id` IS NULL)
        OR
        (`type` = 'transfer'
          AND `category_id` IS NULL
          AND (`account_id` IS NOT NULL OR `to_account_id` IS NOT NULL)
          AND (`account_id` IS NOT NULL OR `investment_txn_id` IS NOT NULL)
          AND (`to_account_id` IS NOT NULL OR `investment_txn_id` IS NOT NULL)
          AND (`account_id` IS NULL OR `to_account_id` IS NULL OR `account_id` != `to_account_id`))
      ))
);
--> statement-breakpoint
INSERT INTO `__new_transactions` (`id`, `profile_id`, `date`, `type`, `amount`, `account_id`, `to_account_id`, `category_id`, `description`, `note`, `investment_txn_id`, `created_at`, `updated_at`)
SELECT `id`, 1, `date`, `type`, `amount`, `account_id`, `to_account_id`, `category_id`, `description`, `note`, `investment_txn_id`, `created_at`, `updated_at` FROM `transactions`;
--> statement-breakpoint
DROP TABLE `transactions`;
--> statement-breakpoint
ALTER TABLE `__new_transactions` RENAME TO `transactions`;
--> statement-breakpoint
CREATE INDEX `transactions_date` ON `transactions` (`date`);
--> statement-breakpoint
CREATE INDEX `transactions_profile_date` ON `transactions` (`profile_id`, `date`);
--> statement-breakpoint
CREATE INDEX `transactions_account_date` ON `transactions` (`account_id`, `date`);
--> statement-breakpoint
CREATE INDEX `transactions_to_account_date` ON `transactions` (`to_account_id`, `date`);
--> statement-breakpoint
CREATE INDEX `transactions_category_date` ON `transactions` (`category_id`, `date`);
