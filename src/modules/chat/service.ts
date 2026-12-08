import prisma from '../../config/prisma';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import { isSmsPhone, splitRiskReasons } from '../../utils/contact';
import { termiiService } from '../../services/termii';
import { whatsappService } from '../../services/whatsapp';
import { brevoService } from '../../services/brevo';
import { aiChat } from '../../services/ai';
import { toPlainText } from '../../utils/plainText';
import { PUSH_TEXT, pushToDoctors } from '../../services/push';
import { calculateEGAWeeks } from '../../services/ega-calculator';
import { humanizeSymptom } from '../../services/summary-generator';
import { buildRiskInput } from '../risk/inputs';
import { deliverySummary } from '../../utils/delivery';

/** She counts as away (and gets an SMS/WhatsApp for a reply) after this long without the app open. */
export const AWAY_MINUTES = 3;
/** Doctors get one reminder when nobody has picked a message up after this long. */
export const REMINDER_MINUTES = 30;
/// When a push notification reached her phone, wait this long for her to read the reply before paying for WhatsApp/SMS
export const PUSH_GRACE_MINUTES = 120;
/** New conversations a patient can start per hour (each one alerts every doctor). */
export const NEW_CHATS_PER_HOUR = 5;

export const WAITING_MESSAGE =
  'Thank you. Your message has been sent to our doctors and a doctor will reply soon. If this is an emergency, go to the nearest hospital now.';
export const CLOSED_MESSAGE = 'This conversation has been closed. If you need more help, send a new message.';

const DOCTOR_NEW_CHAT_TEXT = (link: string) => `9Care AI: A patient needs help on 9Care. Open the chat: ${link}`;
const DOCTOR_REMINDER_TEXT = (link: string) => `9Care AI: A patient is still waiting for a doctor to reply. Open the chat: ${link}`;
const DOCTOR_FOLLOW_UP_TEXT = (link: string) => `9Care AI: Your patient has sent a new message. Open the chat: ${link}`;
// No health details and none of the doctor's reply, only that a reply is waiting
export const PATIENT_REPLY_TEXT = (link: string) =>
  `A doctor has replied to your message on 9Care AI. Tap to continue the chat: ${link}`;

const appUrl = (path: string) => `${env.CORS_ORIGIN.split(',')[0].trim().replace(/\/$/, '')}${path}`;
export const patientChatLink = (id: string) => appUrl(`/chat/${id}`);
export const doctorChatLink = (id: string) => appUrl(`/provider?tab=chats&chat=${id}`);

export const isAway = (lastSeen: Date | null | undefined, now = new Date()) =>
  !lastSeen || now.getTime() - lastSeen.getTime() > AWAY_MINUTES * 60 * 1000;

/** Whether a reply is waiting that she hasn't read. */
export const hasUnreadReply = (c: { last_doctor_message_at: Date | null; patient_read_at: Date | null }) =>
  !!c.last_doctor_message_at && (!c.patient_read_at || c.last_doctor_message_at > c.patient_read_at);

export const hasUnreadForDoctor = (c: { last_patient_message_at: Date | null; doctor_read_at: Date | null }) =>
  !!c.last_patient_message_at && (!c.doctor_read_at || c.last_patient_message_at > c.doctor_read_at);

/**
 * One message on whichever channel works: WhatsApp when the clinic's WhatsApp is
 * connected, otherwise SMS. Returns the channel used, or null.
 */
export async function sendToPhone(phone: string | null | undefined, text: string, whatsappNumber?: string | null) {
  const waTo = whatsappNumber || phone;
  if (waTo && isSmsPhone(waTo)) {
    try {
      const { message_id } = await whatsappService.sendMessage({ to: waTo, message: text });
      if (message_id) return 'whatsapp' as const;
    } catch (err) {
      logger.warn({ err }, 'Chat notification: WhatsApp failed, trying SMS');
    }
  }
  if (phone && isSmsPhone(phone)) {
    try {
      await termiiService.sendSMS({ to: phone, sms: text });
      return 'sms' as const;
    } catch (err) {
      logger.warn({ err }, 'Chat notification: SMS failed');
    }
  }
  return null;
}

/**
 * Doctors get every channel so they don't miss it (they aren't watching the site):
 * SMS and email always, WhatsApp too when the clinic WhatsApp is connected.
 */
async function alertDoctor(doctor: { phone_number: string | null; email: string | null }, text: string, subject: string, link: string) {
  let reached = false;
  if (doctor.phone_number && isSmsPhone(doctor.phone_number)) {
    try {
      await termiiService.sendSMS({ to: doctor.phone_number, sms: text });
      reached = true;
    } catch (err) {
      logger.warn({ err }, 'Chat alert: doctor SMS failed');
    }
    try {
      const { message_id } = await whatsappService.sendMessage({ to: doctor.phone_number, message: text });
      if (message_id) reached = true;
    } catch (err) {
      logger.warn({ err }, 'Chat alert: doctor WhatsApp failed');
    }
  }
  if (doctor.email) {
    try {
      await brevoService.sendEmail({
        to: doctor.email,
        subject,
        htmlContent: `<p>${text.replace(link, '')}</p><p><a href="${link}">Open the chat on 9Care AI</a></p>`,
      });
      reached = true;
    } catch (err) {
      logger.warn({ err }, 'Chat alert: doctor email failed');
    }
  }
  return reached;
}

/** A new message (or a reminder): every doctor. */
/**
 * The clinical team's broadcast contacts (from the chat spec): they always get every new
 * patient message and reminder, on top of the doctor accounts on 9Care.
 */
export const BROADCAST_CONTACTS: { name: string; phone_number: string; email: string }[] = [
  { name: 'Okafor Wealth', phone_number: '+2348034027044', email: 'wokafor5@gmail.com' },
  { name: 'Maureen Etuonovbe', phone_number: '+2347064233429', email: 'maureenetuonovbe@gmail.com' },
  { name: 'Delight', phone_number: '+2348183771600', email: 'delightigbinomwanhia@gmail.com' },
];

type Recipient = { phone_number: string | null; email: string | null };
const phoneKey = (p: string | null) => (p ? p.replace(/\D/g, '').slice(-10) : '');
const emailKey = (e: string | null) => (e ? e.trim().toLowerCase() : '');

/**
 * Doctor accounts plus the broadcast contacts, one entry per person: a contact whose phone or
 * email already belongs to a doctor account is merged into it (and fills a missing phone or email).
 */
export function broadcastRecipients(doctors: Recipient[], contacts: Recipient[] = BROADCAST_CONTACTS): Recipient[] {
  const list: Recipient[] = doctors.map((d) => ({ phone_number: d.phone_number, email: d.email }));
  for (const c of contacts) {
    const same = list.find(
      (r) => (phoneKey(c.phone_number) && phoneKey(r.phone_number) === phoneKey(c.phone_number)) || (emailKey(c.email) && emailKey(r.email) === emailKey(c.email))
    );
    if (same) {
      same.phone_number = same.phone_number || c.phone_number;
      same.email = same.email || c.email;
    } else {
      list.push({ phone_number: c.phone_number, email: c.email });
    }
  }
  return list;
}

/** A new message (or a reminder): every doctor account and every broadcast contact. */
export async function notifyAllDoctors(conversationId: string, reminder = false) {
  const doctors = await prisma.doctor.findMany({ select: { id: true, phone_number: true, email: true } });
  const recipients = broadcastRecipients(doctors);
  const link = doctorChatLink(conversationId);
  const text = reminder ? DOCTOR_REMINDER_TEXT(link) : DOCTOR_NEW_CHAT_TEXT(link);
  const subject = reminder ? '9Care AI: a patient is still waiting for a reply' : '9Care AI: a patient needs help';
  let sent = 0;
  // Phones and computers with notifications on hear first (free, instant); SMS/email as before
  const pushed = await pushToDoctors(reminder ? PUSH_TEXT.doctorReminder(conversationId) : PUSH_TEXT.doctorNewChat(conversationId));
  for (const r of recipients) {
    if (await alertDoctor(r, text, subject, link)) sent += 1;
  }
  logger.info({ conversationId, recipients: recipients.length, sent, pushed, reminder }, 'Doctors told about a patient chat');
  return sent;
}

/** A follow-up in her chat with one doctor: only that doctor, once until they read it. */
export async function notifyAssignedDoctor(conversation: { id: string; doctor_id: string | null; doctor_notified_at: Date | null }) {
  if (!conversation.doctor_id || conversation.doctor_notified_at) return false;
  const doctor = await prisma.doctor.findUnique({ where: { id: conversation.doctor_id }, select: { phone_number: true, email: true } });
  // Claim the notification first so two quick messages send one SMS
  const { count } = await prisma.chatConversation.updateMany({
    where: { id: conversation.id, doctor_notified_at: null },
    data: { doctor_notified_at: new Date() },
  });
  if (!count) return false;
  if (!doctor) return false;
  const link = doctorChatLink(conversation.id);
  return alertDoctor(doctor, DOCTOR_FOLLOW_UP_TEXT(link), '9Care AI: your patient sent a new message', link);
}

/** A doctor replied while she is away: one message until she reads it. */
/** True while a push for this reply was delivered to one of her devices and the grace period has not run out. */
async function pushReachedHer(conversationId: string, replyAt: Date | null, now: Date): Promise<boolean> {
  if (!replyAt) return false;
  if (now.getTime() - replyAt.getTime() >= PUSH_GRACE_MINUTES * 60 * 1000) return false;
  const conversation = await prisma.chatConversation.findUnique({ where: { id: conversationId }, select: { patient_id: true } });
  if (!conversation) return false;
  const delivered = await prisma.pushSubscription.count({
    where: { patient_id: conversation.patient_id, last_success_at: { gte: replyAt } },
  });
  return delivered > 0;
}

export async function notifyPatientOfReply(conversationId: string, now = new Date()) {
  const conversation = await prisma.chatConversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      patient_notified_at: true,
      last_doctor_message_at: true,
      patient_read_at: true,
      patient: { select: { phone_number: true, whatsapp_number: true, whatsapp_consent: true, last_seen_at: true } },
    },
  });
  if (!conversation || conversation.patient_notified_at || !hasUnreadReply(conversation)) return false;
  if (!isAway(conversation.patient.last_seen_at, now)) return false; // she'll see it live
  // A push already reached her phone for this reply: give her time to read it before paying for SMS.
  // The minute job checks again, and sends the fallback once the grace period is over and it is still unread.
  if (await pushReachedHer(conversation.id, conversation.last_doctor_message_at, now)) return false;
  const { count } = await prisma.chatConversation.updateMany({
    where: { id: conversationId, patient_notified_at: null },
    data: { patient_notified_at: now },
  });
  if (!count) return false;
  const p = conversation.patient;
  const channel = await sendToPhone(p.phone_number, PATIENT_REPLY_TEXT(patientChatLink(conversationId)), p.whatsapp_consent ? p.whatsapp_number : null);
  logger.info({ conversationId, channel }, 'Patient told a doctor replied');
  return !!channel;
}

/**
 * Runs every minute: tells patients who left before reading a reply, and reminds
 * doctors once about messages nobody has picked up.
 */
export async function processChatNotifications(now = new Date()) {
  let patientsNotified = 0;
  let reminders = 0;
  const unreadCandidates = await prisma.chatConversation.findMany({
    where: { status: 'open', patient_notified_at: null, last_doctor_message_at: { not: null } },
    select: { id: true, last_doctor_message_at: true, patient_read_at: true },
    take: 200,
  });
  for (const c of unreadCandidates) {
    if (hasUnreadReply(c) && (await notifyPatientOfReply(c.id, now))) patientsNotified += 1;
  }
  const waiting = await prisma.chatConversation.findMany({
    where: {
      status: 'open',
      doctor_id: null,
      reminder_sent_at: null,
      created_at: { lt: new Date(now.getTime() - REMINDER_MINUTES * 60 * 1000) },
    },
    select: { id: true },
    take: 50,
  });
  for (const c of waiting) {
    const { count } = await prisma.chatConversation.updateMany({
      where: { id: c.id, reminder_sent_at: null, doctor_id: null },
      data: { reminder_sent_at: now },
    });
    if (count) {
      await notifyAllDoctors(c.id, true);
      reminders += 1;
    }
  }
  return { patientsNotified, reminders };
}

// ── What the doctor sees at the top of the chat ─────────────────────────────

export type SummaryFact = { label: string; value: string };

const yes = (v: unknown) => ['yes', 'true'].includes(String(v ?? '').trim().toLowerCase()) || v === true;

/** Her key facts, straight from her record (nothing guessed). */
export async function patientFacts(patientId: string, now = new Date()): Promise<SummaryFact[]> {
  const patient = await prisma.patient.findUnique({
    where: { id: patientId },
    include: {
      pregnancies: { orderBy: { id: 'desc' }, take: 1 },
      risk_assessments: { orderBy: { created_at: 'desc' }, take: 1 },
      symptoms: { orderBy: { reported_at: 'desc' }, take: 3 },
      intake_responses: { select: { question_key: true, answer: true } },
    },
  });
  if (!patient) return [];
  const pregnancy = patient.pregnancies[0] ?? null;
  const input = buildRiskInput(patient, pregnancy, patient.intake_responses);
  const intake = new Map(patient.intake_responses.map((r) => [r.question_key, r.answer]));
  const notRecorded = 'Not recorded';

  const delivery = deliverySummary(pregnancy);
  let gestation = notRecorded;
  if (delivery.delivered) gestation = `Delivered${delivery.postpartum ? `, ${delivery.postpartum.label}` : ''}`;
  else if (pregnancy?.lmp_date) gestation = `${calculateEGAWeeks(new Date(pregnancy.lmp_date))} weeks`;

  const history: string[] = [];
  if (input.previous_csection) history.push(`Previous caesarean section${input.previous_cs_count && input.previous_cs_count > 1 ? ` (${input.previous_cs_count})` : ''}`);
  if (input.previous_stillbirth) history.push('Previous stillbirth');
  if (input.previous_child_death_after_birth) history.push('Child died after birth');
  if (input.previous_eclampsia) history.push('Previous eclampsia');
  if (input.previous_hypertension_in_pregnancy) history.push('Hypertension in a previous pregnancy');
  if (input.previous_pph) history.push('Previous postpartum haemorrhage');
  if (input.previous_low_birth_weight) history.push('Previous low birth weight baby');
  if (input.miscarriage_count) history.push(`${input.miscarriage_count} miscarriage${input.miscarriage_count === 1 ? '' : 's'}`);

  const twinsBefore = intake.has('multi_gestation_history') ? (yes(intake.get('multi_gestation_history')) ? 'Yes' : 'No') : notRecorded;
  const risk = patient.risk_assessments[0];
  const reasons = risk ? splitRiskReasons(risk.reasons).clinical : [];
  const g = input.gravidity;
  const p = input.parity;

  const facts: SummaryFact[] = [
    { label: 'Age', value: patient.age != null ? `${patient.age} years` : notRecorded },
    { label: 'Gravidity and parity', value: g != null || p != null ? `G${g ?? '?'} P${p ?? '?'}` : notRecorded },
    { label: 'Gestational age', value: gestation },
    { label: 'Blood group', value: input.rhesus && pregnancy?.blood_group ? `${pregnancy.blood_group} (Rhesus ${input.rhesus})` : String(pregnancy?.blood_group || intake.get('blood_group') || notRecorded) },
    { label: 'Genotype', value: input.genotype || notRecorded },
    { label: 'Medical conditions', value: input.medical_conditions.length ? input.medical_conditions.join(', ') : 'None recorded' },
    { label: 'Bad obstetric history', value: history.length ? history.join('; ') : 'None recorded' },
    { label: 'Previous twin pregnancy', value: twinsBefore },
    { label: 'Risk', value: risk ? `${risk.tier}${reasons.length ? `: ${reasons.slice(0, 4).join('; ')}` : ''}` : 'Not assessed yet' },
  ];
  if (input.is_twin_pregnancy) facts.push({ label: 'This pregnancy', value: 'Twin or multiple pregnancy' });
  if (pregnancy?.important_remarks) facts.push({ label: 'Doctor remarks', value: pregnancy.important_remarks });
  if (patient.symptoms.length) {
    facts.push({
      label: 'Recent symptoms',
      value: patient.symptoms
        .map((s) => `${humanizeSymptom(s.symptom_key)} (${s.severity}, ${s.reported_at.toISOString().slice(0, 10)})`)
        .join('; '),
    });
  }
  return facts;
}

const factsText = (facts: SummaryFact[]) => facts.map((f) => `- ${f.label}: ${f.value}`).join('\n');

/** A short overview for the doctor written from her facts only; plain list text if the AI is unavailable. */
export async function writeSummary(facts: SummaryFact[]): Promise<string> {
  if (!facts.length) return 'No health profile recorded yet.';
  try {
    const text = await aiChat(
      [
        {
          role: 'system',
          content:
            'You brief an obstetrician before they reply to a pregnant patient. Using ONLY the facts given, write 2 or 3 short sentences ' +
            'that lead with what matters most for her safety (risk, bad obstetric history, conditions). Do not add facts, advice, or ' +
            'diagnoses. Mention important items that are not recorded. Plain text, no lists.',
        },
        { role: 'user', content: factsText(facts) },
      ],
      { temperature: 0.1, maxTokens: 220, retries: 1, maxWaitSeconds: 10 }
    );
    if (text) return toPlainText(text);
  } catch (err) {
    logger.warn({ err }, 'Chat summary: AI unavailable, using the facts list');
  }
  return facts.map((f) => `${f.label}: ${f.value}`).join('. ') + '.';
}

const writing = new Set<string>();

/** Writes and saves the doctor's summary for a chat once (in the background). */
export function ensureSummary(conversation: { id: string; patient_id: string; summary: string | null }) {
  if (conversation.summary || writing.has(conversation.id)) return;
  writing.add(conversation.id);
  void (async () => {
    try {
      const summary = await writeSummary(await patientFacts(conversation.patient_id));
      await prisma.chatConversation.update({ where: { id: conversation.id }, data: { summary, summary_at: new Date() } });
    } catch (err) {
      logger.warn({ err, conversationId: conversation.id }, 'Chat summary failed');
    } finally {
      writing.delete(conversation.id);
    }
  })();
}
