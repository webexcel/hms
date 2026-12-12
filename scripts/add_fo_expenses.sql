-- Front Office expenses (paid from FO cash, shown in HR Format B too)
-- Run once on each tenant database in production BEFORE restarting the API:
--   mysql -u <db_user> -p hotel_udhayam < scripts/add_fo_expenses.sql
-- (Dev auto-applies this via sequelize alter:true.)
-- MySQL 8 has no ADD COLUMN IF NOT EXISTS; skip a line if that column already exists.
ALTER TABLE expense_entries ADD COLUMN paid_by VARCHAR(20) NOT NULL DEFAULT 'hr';
ALTER TABLE expense_entries ADD COLUMN shift_handover_id INT NULL;
ALTER TABLE expense_reports ADD COLUMN fo_paid_expenses DECIMAL(12,2) DEFAULT 0 AFTER cash_to_bank;
