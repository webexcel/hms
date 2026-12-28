-- WhatsApp: messages guests send to the hotel (WhatsApp page → Chats)
-- Run once on each tenant database in production BEFORE restarting the API:
--   mysql -u <db_user> -p hotel_udhayam < scripts/add_whatsapp_incoming.sql
-- (Dev auto-applies this via sequelize alter:true.)

CREATE TABLE IF NOT EXISTS whatsapp_incoming (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  from_phone VARCHAR(20) NOT NULL,
  profile_name VARCHAR(150) NULL,
  guest_id INT NULL,
  message_type VARCHAR(20) NOT NULL,
  body TEXT NULL,
  wa_message_id VARCHAR(120) NOT NULL,
  received_at DATETIME NOT NULL,
  read_at DATETIME NULL,
  read_by INT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  UNIQUE KEY whatsapp_incoming_wa_message_id_unique (wa_message_id),
  KEY whatsapp_incoming_from_phone (from_phone),
  KEY whatsapp_incoming_read_at (read_at)
) DEFAULT CHARSET=utf8mb4;
