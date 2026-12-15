CREATE TABLE `payment_payouts` (
 `id` INTEGER NOT NULL AUTO_INCREMENT, `_id` CHAR(36) NOT NULL,
 `office_id` CHAR(36) NOT NULL, `client_id` CHAR(36) NOT NULL, `api_credential_id` CHAR(36) NOT NULL,
 `fingerprint` CHAR(64) NOT NULL, `receiver_ciphertext` TEXT NOT NULL,
 `environment` VARCHAR(20) NOT NULL, `currency` VARCHAR(3) NOT NULL,
 `amount_minor` INTEGER NOT NULL, `fee_minor` INTEGER NOT NULL DEFAULT 0,
 `gateway_batch_id` VARCHAR(100) NULL, `state` VARCHAR(30) NOT NULL DEFAULT 'created',
 `claimed_at` DATETIME(3) NULL, `checked_at` DATETIME(3) NULL, `changes_history` JSON NOT NULL,
 `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updated_at` DATETIME(3) NOT NULL,
 PRIMARY KEY (`id`), UNIQUE INDEX `payment_payouts__id_key` (`_id`),
 UNIQUE INDEX `payment_payouts_gateway_batch_id_key` (`gateway_batch_id`),
 INDEX `payment_payouts_office_id_client_id_state_idx` (`office_id`, `client_id`, `state`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
