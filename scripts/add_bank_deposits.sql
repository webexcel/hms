-- Format B: "Deposited to Bank" (HR cash deposited back into bank — money out)
-- Run once on each tenant database in production BEFORE restarting the API:
--   mysql -u <db_user> -p hotel_udhayam < scripts/add_bank_deposits.sql
-- (Dev auto-applies this via sequelize alter:true.)

CREATE TABLE IF NOT EXISTS bank_deposits (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  amount DECIMAL(12,2) NOT NULL,
  notes VARCHAR(255) NULL,
  deposit_date DATE NOT NULL,
  created_by INT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

-- MySQL 8 has no ADD COLUMN IF NOT EXISTS; skip this line if the column already exists.
ALTER TABLE expense_reports
  ADD COLUMN cash_to_bank DECIMAL(12,2) DEFAULT 0 AFTER cash_from_gpay;
