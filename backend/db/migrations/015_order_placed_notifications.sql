ALTER TABLE driver_notifications
  MODIFY COLUMN notification_type ENUM(
    'application_approved',
    'application_rejected',
    'sponsor_dropped',
    'sponsor_suspended',
    'order_placed'
  ) NOT NULL;