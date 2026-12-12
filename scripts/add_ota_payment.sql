-- OTA bookings: prepaid (OTA collects, pays hotel later) or pay at hotel (guest pays at desk)
-- Run once on each tenant database in production BEFORE restarting the API:
--   mysql -u <db_user> -p hotel_udhayam < scripts/add_ota_payment.sql
-- (Dev auto-applies this via sequelize alter:true.)
-- MySQL 8 has no ADD COLUMN IF NOT EXISTS; skip this if the column already exists.
ALTER TABLE reservations ADD COLUMN ota_payment VARCHAR(20) NULL DEFAULT NULL;
