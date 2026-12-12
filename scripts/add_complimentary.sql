-- Complimentary (Rs 0) stays
-- Run once on each tenant database in production BEFORE restarting the API:
--   mysql -u <db_user> -p hotel_udhayam < scripts/add_complimentary.sql
-- (Dev auto-applies this via sequelize alter:true.)
-- MySQL 8 has no ADD COLUMN IF NOT EXISTS; skip this if the column already exists.
ALTER TABLE reservations
  ADD COLUMN is_complimentary TINYINT(1) NOT NULL DEFAULT 0;
