-- The two starter sponsor organizations (originally inserted by
-- migrations/002_driver_applications.sql). The other seed files expect
-- them at sponsor_id 1 and 2, so run this first on a new database.
-- Safe to rerun: existing sponsor_ids are left alone.
INSERT IGNORE INTO sponsors (sponsor_id, name, description, point_conversion_rate) VALUES
  (1, 'Acme Trucking', 'Test sponsor for development', 1.0000),
  (2, 'Roadrunner Logistics', 'Test sponsor for development', 0.8000);
