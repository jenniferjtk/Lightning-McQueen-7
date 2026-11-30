-- Sprint numbers and release dates shown on the About page (one row per
-- sprint). Safe to rerun: existing version_ids are left alone.
INSERT IGNORE INTO about_page (version_id, sprint_num, release_date) VALUES
  (1, 0, '2026-09-08'),
  (2, 1, '2026-09-15'),
  (3, 2, '2026-09-22'),
  (4, 3, '2026-09-29'),
  (5, 4, '2026-10-06'),
  (6, 5, '2026-10-20'),
  (7, 6, '2026-10-27'),
  (8, 7, '2026-11-03'),
  (9, 8, '2026-11-10'),
  (10, 9, '2026-11-17'),
  (11, 10, '2026-11-29');
