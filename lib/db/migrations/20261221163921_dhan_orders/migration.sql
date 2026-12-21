CREATE TABLE `broker_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`account_key` text NOT NULL,
	`profile_id` integer NOT NULL,
	`user_id` integer,
	`broker` text DEFAULT 'dhan' NOT NULL,
	`order_kind` text NOT NULL,
	`action` text NOT NULL,
	`correlation_id` text,
	`dhan_order_id` text,
	`security_id` text,
	`symbol` text,
	`exchange_segment` text,
	`transaction_type` text,
	`product_type` text,
	`order_type` text,
	`order_flag` text,
	`leg_name` text,
	`quantity` integer,
	`price` text,
	`trigger_price` text,
	`request_json` text,
	`response_json` text,
	`status` text NOT NULL,
	`order_status` text,
	`error_message` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT `fk_broker_orders_profile_id_profiles_id_fk` FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_broker_orders_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `broker_orders_profile_created` ON `broker_orders` (`profile_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `broker_orders_account_created` ON `broker_orders` (`account_key`,`created_at`);