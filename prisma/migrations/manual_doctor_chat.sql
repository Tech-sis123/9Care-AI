-- Chat with a doctor + consent to use conversations to improve 9Care AI.
-- Run once in Supabase SQL Editor (or any Postgres client) BEFORE deploying the backend.
-- Safe to re-run: uses IF NOT EXISTS.

ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "ai_consent_at" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "chat_conversations" (
  "id" TEXT NOT NULL,
  "patient_id" TEXT NOT NULL,
  "doctor_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'open',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "assigned_at" TIMESTAMP(3),
  "closed_at" TIMESTAMP(3),
  "last_message_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_patient_message_at" TIMESTAMP(3),
  "last_doctor_message_at" TIMESTAMP(3),
  "patient_read_at" TIMESTAMP(3),
  "doctor_read_at" TIMESTAMP(3),
  "patient_notified_at" TIMESTAMP(3),
  "doctor_notified_at" TIMESTAMP(3),
  "reminder_sent_at" TIMESTAMP(3),
  "summary" TEXT,
  "summary_at" TIMESTAMP(3),
  CONSTRAINT "chat_conversations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "chat_messages" (
  "id" TEXT NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "sender" TEXT NOT NULL,
  "doctor_id" TEXT,
  "body" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "chat_conversations_patient_id_last_message_at_idx" ON "chat_conversations"("patient_id", "last_message_at");
CREATE INDEX IF NOT EXISTS "chat_conversations_doctor_id_status_idx" ON "chat_conversations"("doctor_id", "status");
CREATE INDEX IF NOT EXISTS "chat_conversations_status_doctor_id_created_at_idx" ON "chat_conversations"("status", "doctor_id", "created_at");
CREATE INDEX IF NOT EXISTS "chat_messages_conversation_id_created_at_idx" ON "chat_messages"("conversation_id", "created_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chat_conversations_patient_id_fkey') THEN
    ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_patient_id_fkey"
      FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chat_conversations_doctor_id_fkey') THEN
    ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_doctor_id_fkey"
      FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chat_messages_conversation_id_fkey') THEN
    ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_conversation_id_fkey"
      FOREIGN KEY ("conversation_id") REFERENCES "chat_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
