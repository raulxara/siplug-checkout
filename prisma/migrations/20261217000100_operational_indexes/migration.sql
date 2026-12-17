CREATE INDEX `sp_payment_reference` ON `payment_transactions` (office_id, client_id, external_reference, api_credential_id, id);
CREATE INDEX `sp_payment_reconcile` ON `payment_transactions` (status, created_at, updated_at);
CREATE INDEX `sp_webhook_verified` ON `payment_webhook_events` (payment_transaction_id, provider, status, created_at);
CREATE INDEX `sp_subscription_lookup` ON `subscriptions` (office_id, client_id, external_reference);
CREATE INDEX `sp_first_paid_invoice` ON `subscription_invoices` (subscription_id, status, id);
