/**
 * Web push: notifications on patients' and doctors' phones and computers for chat messages.
 *
 * Free (browsers' own push services), not blocked by DND like SMS. Delivery is best effort,
 * so SMS/email alerts stay as they are. Every function here swallows its errors: a push
 * problem (or the push tables not created yet) must never break the chat itself.
 *
 * Signing keys (VAPID): VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY if set, otherwise created once and
 * kept in app_settings, so no hosting setup is needed.
 */
import webpush from 'web-push';
import prisma from '../config/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';

export interface PushMessage {
  title: string;
  body: string;
  /** Page to open when tapped, e.g. /chat/abc */
  url: string;
  /** Same tag = replaces the earlier notification (one per chat, not a pile) */
  tag?: string;
}

export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export type PushOwner = { patient_id: string } | { doctor_id: string };

const KEYS_SETTING = 'vapid_keys';
let cachedKeys: { publicKey: string; privateKey: string } | null = null;

/** The server's push signing keys (created on first use and saved). */
export async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  if (cachedKeys) return cachedKeys;
  const saved = await prisma.appSetting.findUnique({ where: { key: KEYS_SETTING } });
  if (!saved) {
    // If two servers start at once, the first insert wins and both read it back
    await prisma.appSetting.createMany({
      data: [{ key: KEYS_SETTING, value: JSON.stringify(webpush.generateVAPIDKeys()) }],
      skipDuplicates: true,
    });
  }
  const row = saved ?? (await prisma.appSetting.findUnique({ where: { key: KEYS_SETTING } }));
  cachedKeys = JSON.parse(row!.value);
  return cachedKeys!;
}

/** Contact the push services can reach us on (they require one) */
const vapidSubject = () => {
  const site = env.CORS_ORIGIN.split(',')[0].trim();
  return /^https:\/\//.test(site) ? site : 'https://www.9careai.com';
};

/**
 * Saves this browser for the signed-in person. A browser can serve one patient and one doctor at
 * once (a doctor testing both sides on her phone); a new patient signing in on a shared phone
 * replaces the previous patient, and the same for doctors.
 */
export async function saveSubscription(owner: PushOwner, sub: BrowserSubscription, userAgent?: string) {
  await prisma.pushSubscription.upsert({
    where: { endpoint: sub.endpoint },
    create: { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: userAgent?.slice(0, 300), ...owner },
    update: { p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: userAgent?.slice(0, 300), ...owner },
  });
}

/** Stops notifications to this browser for this person (on sign-out); the other role on it keeps them. */
export async function removeSubscription(owner: PushOwner, endpoint: string) {
  const [field, other] = 'patient_id' in owner ? (['patient_id', 'doctor_id'] as const) : (['doctor_id', 'patient_id'] as const);
  // Still used by the other role here: only unlink this person
  await prisma.pushSubscription.updateMany({ where: { endpoint, ...owner, NOT: { [other]: null } }, data: { [field]: null } });
  await prisma.pushSubscription.deleteMany({ where: { endpoint, ...owner } });
}

async function sendTo(where: object, message: PushMessage): Promise<number> {
  try {
    const subs = await prisma.pushSubscription.findMany({ where });
    if (!subs.length) return 0;
    const { publicKey, privateKey } = await vapidKeys();
    const payload = JSON.stringify(message);
    let delivered = 0;
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            TTL: 24 * 60 * 60, // try for a day if the phone is off
            urgency: 'high',
            vapidDetails: { subject: vapidSubject(), publicKey, privateKey },
          });
          delivered += 1;
          await prisma.pushSubscription.update({ where: { id: s.id }, data: { last_success_at: new Date() } }).catch(() => {});
        } catch (err: any) {
          // Gone (she turned notifications off, cleared the browser, or reinstalled): forget it
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            await prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => {});
          } else {
            logger.warn({ status: err?.statusCode, err: String(err?.body || err?.message || err).slice(0, 200) }, 'Push not delivered');
          }
        }
      })
    );
    return delivered;
  } catch (err) {
    logger.warn({ err }, 'Push unavailable');
    return 0;
  }
}

export const pushToPatient = (patientId: string, message: PushMessage) => sendTo({ patient_id: patientId }, message);

/** Doctors by id, or every doctor with notifications on when no ids are given */
export const pushToDoctors = (message: PushMessage, doctorIds?: string[]) =>
  sendTo(doctorIds ? { doctor_id: { in: doctorIds } } : { doctor_id: { not: null } }, message);

// What the notifications say. No health details: they show on lock screens.
export const PUSH_TEXT = {
  patientReply: (chatId: string): PushMessage => ({
    title: '9Care AI',
    body: 'A doctor replied to your message. Tap to read.',
    url: `/chat/${chatId}`,
    tag: `chat-${chatId}`,
  }),
  doctorNewChat: (chatId: string): PushMessage => ({
    title: '9Care AI: a patient needs help',
    body: 'A patient sent a message and is waiting for a doctor. Tap to reply.',
    url: `/provider?tab=chats&chat=${chatId}`,
    tag: `chat-${chatId}`,
  }),
  doctorReminder: (chatId: string): PushMessage => ({
    title: '9Care AI: a patient is still waiting',
    body: 'Nobody has replied to a patient for 30 minutes. Tap to reply.',
    url: `/provider?tab=chats&chat=${chatId}`,
    tag: `chat-${chatId}`,
  }),
  doctorFollowUp: (chatId: string): PushMessage => ({
    title: '9Care AI',
    body: 'Your patient sent a new message. Tap to reply.',
    url: `/provider?tab=chats&chat=${chatId}`,
    tag: `chat-${chatId}`,
  }),
};
