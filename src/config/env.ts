import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  PORT: z.string().default('3000'),
  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  UPSTASH_REDIS_REST_URL: z.string().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
  JWT_SECRET: z.string().min(16),
  JWT_ACCESS_EXPIRY: z.string().default('15m'),
  JWT_REFRESH_EXPIRY: z.string().default('7d'),
  TERMII_API_KEY: z.string().default(''),
  TERMII_SENDER_ID: z.string().default('9Care'),
  TERMII_BASE_URL: z.string().default('https://api.ng.termii.com/api'),
  BREVO_API_KEY: z.string().default(''),
  BREVO_SENDER_EMAIL: z.string().default('noreply@9care.ng'),
  SENTRY_DSN: z.string().default(''),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.string().default('info'),
  GROQ_API_KEY: z.string().default(''),
  /// Model for all AI features. A model starting with "claude" uses Anthropic's API with ANTHROPIC_API_KEY;
  /// any other model uses the OpenAI-style API below (e.g. openai/gpt-oss-120b on Groq).
  AI_MODEL: z.string().default('claude-haiku-5-5'),
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_BASE_URL: z.string().default('https://api.anthropic.com'),
  /// How much Claude thinks before answering (patient chat, lessons, chat summaries). medium is Claude Haiku 5.5's
  /// own default; low is faster and cheaper but follows the safety and style rules less closely.
  AI_EFFORT: z.enum(['low', 'medium', 'high']).default('medium'),
  /// The Clinician Assistant (doctors' look-ups): follows the protocol rules more strictly with more thinking,
  /// at the cost of a few more seconds per answer.
  AI_DOCTOR_EFFORT: z.enum(['low', 'medium', 'high']).default('medium'),
  /// Model for the Clinician Assistant only (doctors' look-ups need broad medical knowledge; the patient chat
  /// keeps AI_MODEL). Set to claude-haiku-5-5 to go back to the cheaper model.
  AI_DOCTOR_MODEL: z.string().default('claude-sonnet-5-5'),
  /// Scanned WHO passages in the Clinician Assistant's prompt. Off: they are written for first-level health
  /// workers and keyword search often picks off-topic pages. Turn on only after checking answers with them.
  AI_DOCTOR_WHO_PASSAGES: z.enum(['on', 'off']).default('off'),
  /// Any provider with an OpenAI-style chat API (Groq, OpenAI, Together, OpenRouter, Gemini's OpenAI endpoint...).
  /// Leave both empty to keep using Groq with GROQ_API_KEY.
  AI_BASE_URL: z.string().default('https://api.groq.com/openai/v1'),
  AI_API_KEY: z.string().default(''),
  /// Web push signing keys. Optional: without them the server creates a pair once and keeps it in the database.
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  CRON_SECRET: z.string().default('my-super-secret-cron-key'),
  /// Clinic WhatsApp number for patient support (digits with country code, no +).
  /// Live number: +234 816 025 3713 (0816 025 3713)
  SUPPORT_WHATSAPP_NUMBER: z.string().default('2348160253713'),
  /// Temporary: lets patients regain access by matching their biodata. Set to 'false' to switch off.
  PATIENT_RECOVERY_ENABLED: z.string().default('true'),
  /// 'true': patients see each other's lesson comments (first name only) and the doctors' replies.
  /// 'false': each patient sees only her own comments and the replies to them.
  EDUCATION_COMMENTS_PUBLIC: z.string().default('true'),
  /// Auto-reply menu bot for messages sent to the clinic WhatsApp number. Set to 'false' to switch off.
  WHATSAPP_BOT_ENABLED: z.string().default('true'),
  /// Folder for the linked WhatsApp session (scanning the QR code once saves it here)
  WHATSAPP_AUTH_PATH: z.string().default('./.wwebjs_auth'),
  /// Chrome/Chromium for WhatsApp. Empty: Chrome in its usual Windows place if present, otherwise Puppeteer's own
  WHATSAPP_CHROME_PATH: z.string().default(''),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const data = parsed.data;

// Automatically construct REDIS_URL if Upstash REST parameters are provided
if (data.UPSTASH_REDIS_REST_URL && data.UPSTASH_REDIS_REST_TOKEN) {
  const host = data.UPSTASH_REDIS_REST_URL.replace(/^https?:\/\//, '');
  data.REDIS_URL = `rediss://default:${data.UPSTASH_REDIS_REST_TOKEN}@${host}:6379`;
}

export const env = data;
