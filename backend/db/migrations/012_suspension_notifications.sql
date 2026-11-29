ALTER TABLE driver_notifications
  MODIFY COLUMN notification_type ENUM(
    'application_approved',
    'sponsor_dropped',
    'sponsor_suspended'
  ) NOT NULL,
  ADD COLUMN reason VARCHAR(1000) NULL,
  ADD COLUMN suspended_until DATETIME NULL,
  ADD INDEX idx_driver_notifications_suspension (driver_user_id, suspended_until, read_at);

CREATE TABLE IF NOT EXISTS driver_notification_preferences (
  driver_user_id INT NOT NULL,
  point_changes BOOLEAN NOT NULL DEFAULT TRUE,
  order_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  sponsor_messages BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (driver_user_id),
  CONSTRAINT fk_driver_notification_preferences_driver
    FOREIGN KEY (driver_user_id) REFERENCES users(user_id)
    ON DELETE CASCADE
) ENGINE=InnoDB;
