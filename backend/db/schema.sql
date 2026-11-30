-- Lightning McQueen (Team 07): the complete database structure.
--
-- Generated from the live Team07_DB on Nov 29, 2026, after every migration in
-- backend/db/migrations/ had been applied. To recreate the database from
-- scratch, create an empty MySQL 8 database, select it, and run this file;
-- then run the seeds in backend/db/seeds/ (see the README).
--
-- Tables are ordered so each one comes after the tables its foreign keys
-- point at. A few relationships (point logs, sponsor rules, audit events)
-- are kept by the application without foreign keys, as in production.

CREATE TABLE IF NOT EXISTS `sponsors` (
  `sponsor_id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(255) NOT NULL,
  `description` text,
  `point_conversion_rate` decimal(10,4) NOT NULL DEFAULT '1.0000',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`sponsor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `users` (
  `user_id` int NOT NULL AUTO_INCREMENT,
  `email` varchar(255) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `role` enum('driver','sponsor','admin') NOT NULL,
  `first_name` varchar(100) DEFAULT NULL,
  `last_name` varchar(100) DEFAULT NULL,
  `phone` varchar(30) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `sponsor_id` int DEFAULT NULL,
  `shipping_address` varchar(255) DEFAULT NULL,
  `shipping_city` varchar(100) DEFAULT NULL,
  `shipping_state` varchar(100) DEFAULT NULL,
  `shipping_postal_code` varchar(20) DEFAULT NULL,
  `shipping_country` varchar(100) DEFAULT NULL,
  `account_status` varchar(20) NOT NULL DEFAULT 'active',
  `suspended_until` datetime DEFAULT NULL,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `email` (`email`),
  KEY `fk_users_sponsor` (`sponsor_id`),
  CONSTRAINT `fk_users_sponsor` FOREIGN KEY (`sponsor_id`) REFERENCES `sponsors` (`sponsor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `about_page` (
  `version_id` int NOT NULL AUTO_INCREMENT,
  `sprint_num` int DEFAULT NULL,
  `release_date` date DEFAULT NULL,
  PRIMARY KEY (`version_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `sessions` (
  `session_id` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `expires` int unsigned NOT NULL,
  `data` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
  PRIMARY KEY (`session_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `cached_products` (
  `product_id` int NOT NULL,
  `title` varchar(255) NOT NULL,
  `price` decimal(10,2) NOT NULL,
  `description` text,
  `category` varchar(100) NOT NULL DEFAULT '',
  `image_url` varchar(500) DEFAULT NULL,
  `fetched_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`product_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `sponsor_rules` (
  `rule_id` int NOT NULL AUTO_INCREMENT,
  `sponsor_id` int DEFAULT NULL,
  `pt_value` int NOT NULL DEFAULT '1',
  `description` varchar(45) DEFAULT NULL,
  `frequency` varchar(45) DEFAULT NULL,
  PRIMARY KEY (`rule_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `point_audit_log` (
  `log_id` int NOT NULL AUTO_INCREMENT,
  `actor_id` int NOT NULL,
  `sponsor_rule_id` int NOT NULL,
  `affected_user_id` int NOT NULL,
  `timestamp` date NOT NULL,
  `comment` varchar(45) DEFAULT NULL,
  PRIMARY KEY (`log_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `point_change_reports` (
  `report_id` int NOT NULL AUTO_INCREMENT,
  `reporter_id` int NOT NULL,
  `reporter_role` enum('driver','sponsor') NOT NULL,
  `point_log_id` int NOT NULL,
  `affected_user_id` int NOT NULL,
  `description` varchar(45) NOT NULL,
  `pt_value` int NOT NULL,
  `details` varchar(1000) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`report_id`),
  UNIQUE KEY `uq_point_change_reporter` (`reporter_id`,`point_log_id`),
  KEY `idx_point_change_reports_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `audit_events` (
  `event_id` bigint NOT NULL AUTO_INCREMENT,
  `category` enum('driver_application','password_change','login_attempt') NOT NULL,
  `sponsor_id` int DEFAULT NULL,
  `actor_user_id` int DEFAULT NULL,
  `affected_user_id` int DEFAULT NULL,
  `occurred_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `status` varchar(20) DEFAULT NULL,
  `reason` varchar(500) DEFAULT NULL,
  `change_type` varchar(50) DEFAULT NULL,
  `username` varchar(255) DEFAULT NULL,
  `success` tinyint(1) DEFAULT NULL,
  PRIMARY KEY (`event_id`),
  KEY `idx_audit_events_category_date` (`category`,`occurred_at`),
  KEY `idx_audit_events_driver_date` (`affected_user_id`,`occurred_at`),
  KEY `idx_audit_events_sponsor_date` (`sponsor_id`,`occurred_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `driver_applications` (
  `application_id` int NOT NULL AUTO_INCREMENT,
  `driver_user_id` int NOT NULL,
  `sponsor_id` int NOT NULL,
  `status` enum('pending','approved','rejected','withdrawn') NOT NULL DEFAULT 'pending',
  `submitted_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `decided_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`application_id`),
  KEY `driver_user_id` (`driver_user_id`),
  KEY `sponsor_id` (`sponsor_id`),
  CONSTRAINT `driver_applications_ibfk_1` FOREIGN KEY (`driver_user_id`) REFERENCES `users` (`user_id`),
  CONSTRAINT `driver_applications_ibfk_2` FOREIGN KEY (`sponsor_id`) REFERENCES `sponsors` (`sponsor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `sponsor_catalog` (
  `sponsor_id` int NOT NULL,
  `product_id` int NOT NULL,
  `category_tag` varchar(100) DEFAULT NULL,
  `added_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `stock_quantity` int unsigned DEFAULT NULL,
  PRIMARY KEY (`sponsor_id`,`product_id`),
  KEY `idx_sponsor_catalog_product` (`product_id`),
  CONSTRAINT `fk_sponsor_catalog_product` FOREIGN KEY (`product_id`) REFERENCES `cached_products` (`product_id`),
  CONSTRAINT `fk_sponsor_catalog_sponsor` FOREIGN KEY (`sponsor_id`) REFERENCES `sponsors` (`sponsor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `orders` (
  `order_id` int NOT NULL AUTO_INCREMENT,
  `driver_user_id` int NOT NULL,
  `sponsor_id` int NOT NULL,
  `product_id` int NOT NULL,
  `product_title` varchar(255) NOT NULL,
  `unit_price` decimal(10,2) NOT NULL,
  `point_cost` int unsigned NOT NULL,
  `status` enum('pending','shipped','delivered','canceled') NOT NULL DEFAULT 'pending',
  `shipping_address` varchar(255) NOT NULL,
  `shipping_city` varchar(100) NOT NULL,
  `shipping_state` varchar(100) DEFAULT NULL,
  `shipping_postal_code` varchar(20) NOT NULL,
  `shipping_country` varchar(100) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`order_id`),
  KEY `idx_orders_driver_sponsor` (`driver_user_id`,`sponsor_id`),
  KEY `fk_orders_sponsor` (`sponsor_id`),
  KEY `fk_orders_product` (`product_id`),
  CONSTRAINT `fk_orders_driver` FOREIGN KEY (`driver_user_id`) REFERENCES `users` (`user_id`),
  CONSTRAINT `fk_orders_product` FOREIGN KEY (`product_id`) REFERENCES `cached_products` (`product_id`),
  CONSTRAINT `fk_orders_sponsor` FOREIGN KEY (`sponsor_id`) REFERENCES `sponsors` (`sponsor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `driver_notifications` (
  `notification_id` int NOT NULL AUTO_INCREMENT,
  `driver_user_id` int NOT NULL,
  `sponsor_id` int NOT NULL,
  `notification_type` enum('application_approved','application_rejected','sponsor_dropped','sponsor_suspended','order_placed') NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `read_at` timestamp NULL DEFAULT NULL,
  `message` varchar(1000) DEFAULT NULL,
  `reason` varchar(1000) DEFAULT NULL,
  `suspended_until` datetime DEFAULT NULL,
  PRIMARY KEY (`notification_id`),
  KEY `idx_driver_notifications_unread` (`driver_user_id`,`read_at`,`created_at`),
  KEY `fk_driver_notifications_sponsor` (`sponsor_id`),
  KEY `idx_driver_notifications_suspension` (`driver_user_id`,`suspended_until`,`read_at`),
  CONSTRAINT `fk_driver_notifications_driver` FOREIGN KEY (`driver_user_id`) REFERENCES `users` (`user_id`),
  CONSTRAINT `fk_driver_notifications_sponsor` FOREIGN KEY (`sponsor_id`) REFERENCES `sponsors` (`sponsor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `driver_notification_preferences` (
  `driver_user_id` int NOT NULL,
  `point_changes` tinyint(1) NOT NULL DEFAULT '1',
  `order_alerts` tinyint(1) NOT NULL DEFAULT '1',
  `sponsor_messages` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`driver_user_id`),
  CONSTRAINT `fk_notification_preferences_driver` FOREIGN KEY (`driver_user_id`) REFERENCES `users` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

CREATE TABLE IF NOT EXISTS `sponsor_driver_removals` (
  `removal_id` int NOT NULL AUTO_INCREMENT,
  `driver_user_id` int NOT NULL,
  `sponsor_id` int NOT NULL,
  `removed_by` int NOT NULL,
  `reason` varchar(1000) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`removal_id`),
  KEY `idx_sponsor_driver_removals_driver` (`driver_user_id`,`created_at`),
  KEY `idx_sponsor_driver_removals_sponsor` (`sponsor_id`,`created_at`),
  KEY `fk_sponsor_driver_removals_actor` (`removed_by`),
  CONSTRAINT `fk_sponsor_driver_removals_actor` FOREIGN KEY (`removed_by`) REFERENCES `users` (`user_id`),
  CONSTRAINT `fk_sponsor_driver_removals_driver` FOREIGN KEY (`driver_user_id`) REFERENCES `users` (`user_id`),
  CONSTRAINT `fk_sponsor_driver_removals_sponsor` FOREIGN KEY (`sponsor_id`) REFERENCES `sponsors` (`sponsor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
;

