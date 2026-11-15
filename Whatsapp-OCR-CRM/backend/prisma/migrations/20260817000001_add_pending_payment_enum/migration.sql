-- Add PENDING_PAYMENT to SubscriptionStatus enum (own transaction; safe for subsequent use).
ALTER TYPE "SubscriptionStatus" ADD VALUE IF NOT EXISTS 'PENDING_PAYMENT' BEFORE 'ACTIVE';
