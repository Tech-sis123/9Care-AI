import { Response, NextFunction } from 'express';
import prisma from '../../config/prisma';
import { AuthRequest } from '../../utils/types';
import { AppError, ConflictError, ForbiddenError, NotFoundError, TooManyRequestsError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { PUSH_TEXT, pushToDoctors, pushToPatient } from '../../services/push';
import {
  CLOSED_MESSAGE,
  NEW_CHATS_PER_HOUR,
  WAITING_MESSAGE,
  ensureSummary,
  hasUnreadForDoctor,
  hasUnreadReply,
  notifyAllDoctors,
  notifyAssignedDoctor,
  notifyPatientOfReply,
  patientFacts,
} from './service';

const doctorLabel = (name?: string | null) => (name ? (/^dr\.?\s/i.test(name) ? name : `Dr ${name}`) : null);

const messageView = (m: { id: string; sender: string; body: string; created_at: Date }) => ({
  id: m.id,
  sender: m.sender,
  body: m.body,
  created_at: m.created_at,
});

/** She has to agree before her first message (the notice says chats improve 9Care AI). */
class ConsentRequiredError extends AppError {
  constructor() {
    super('Please agree to the notice before sending a message', 403);
  }
}

async function requireConsent(patientId: string) {
  const p = await prisma.patient.findUnique({ where: { id: patientId }, select: { ai_consent_at: true } });
  if (!p?.ai_consent_at) throw new ConsentRequiredError();
}

const lastMessageSelect = { orderBy: { created_at: 'desc' as const }, take: 1, select: { body: true, sender: true, created_at: true } };

export const chatController = {
  // ── Patient ───────────────────────────────────────────────────────────────

  /** GET /chats: her conversations, newest first. */
  async listMine(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const rows = await prisma.chatConversation.findMany({
        where: { patient_id: req.user!.id },
        orderBy: { last_message_at: 'desc' },
        take: 50,
        include: { doctor: { select: { name: true } }, messages: lastMessageSelect },
      });
      res.status(200).json({
        conversations: rows.map((c) => ({
          id: c.id,
          status: c.status,
          doctor_name: doctorLabel(c.doctor?.name),
          last_message: c.messages[0] ? messageView({ id: '', ...c.messages[0] }) : null,
          last_message_at: c.last_message_at,
          unread: hasUnreadReply(c),
        })),
      });
    } catch (err) {
      next(err);
    }
  },

  /** GET /chats/unread: number of chats with a reply she hasn't read (for the home screen marker). */
  async unreadCount(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const rows = await prisma.chatConversation.findMany({
        where: { patient_id: req.user!.id, last_doctor_message_at: { not: null } },
        select: { last_doctor_message_at: true, patient_read_at: true },
      });
      res.status(200).json({ unread: rows.filter(hasUnreadReply).length });
    } catch (err) {
      next(err);
    }
  },

  /** POST /chats: a new question, sent to every doctor. */
  async start(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      await requireConsent(patientId);
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const recent = await prisma.chatConversation.count({ where: { patient_id: patientId, created_at: { gte: hourAgo } } });
      if (recent >= NEW_CHATS_PER_HOUR) {
        throw new TooManyRequestsError('You have sent several new messages. Please wait for a doctor to reply, or continue in an open chat.');
      }
      const now = new Date();
      const conversation = await prisma.chatConversation.create({
        data: {
          patient_id: patientId,
          last_message_at: now,
          last_patient_message_at: now,
          patient_read_at: now,
          messages: {
            create: [
              { sender: 'patient', body: req.body.body, created_at: now },
              { sender: 'system', body: WAITING_MESSAGE, created_at: new Date(now.getTime() + 1) },
            ],
          },
        },
        include: { messages: { orderBy: { created_at: 'asc' } } },
      });
      void notifyAllDoctors(conversation.id).catch((err) => logger.warn({ err }, 'Doctor broadcast failed'));
      res.status(201).json({
        conversation: { id: conversation.id, status: conversation.status, doctor_name: null, messages: conversation.messages.map(messageView) },
      });
    } catch (err) {
      next(err);
    }
  },

  /** GET /chats/:id: one of her chats; marks the doctor's replies as read. */
  async getMine(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const c = await prisma.chatConversation.findFirst({
        where: { id: req.params.id as string, patient_id: req.user!.id },
        include: { doctor: { select: { name: true } }, messages: { orderBy: { created_at: 'asc' } } },
      });
      if (!c) throw new NotFoundError('Chat not found');
      if (hasUnreadReply(c) || c.patient_notified_at) {
        await prisma.chatConversation.update({ where: { id: c.id }, data: { patient_read_at: new Date(), patient_notified_at: null } });
      }
      res.status(200).json({
        conversation: { id: c.id, status: c.status, doctor_name: doctorLabel(c.doctor?.name), messages: c.messages.map(messageView) },
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /chats/:id/messages: a follow-up in her open chat (only her doctor is told). */
  async sendMine(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      await requireConsent(patientId);
      const c = await prisma.chatConversation.findFirst({ where: { id: req.params.id as string, patient_id: patientId } });
      if (!c) throw new NotFoundError('Chat not found');
      if (c.status !== 'open') throw new ConflictError('This chat is closed. Send a new message instead.');
      const now = new Date();
      const [message] = await prisma.$transaction([
        prisma.chatMessage.create({ data: { conversation_id: c.id, sender: 'patient', body: req.body.body, created_at: now } }),
        prisma.chatConversation.update({
          where: { id: c.id },
          data: { last_message_at: now, last_patient_message_at: now, patient_read_at: now },
        }),
      ]);
      // Waiting for a doctor: everyone was already told. Assigned: a notification to that doctor's
      // devices for every message (one per chat, replacing the last), and SMS/email once until they read it.
      if (c.doctor_id) {
        void pushToDoctors(PUSH_TEXT.doctorFollowUp(c.id), [c.doctor_id]);
        void notifyAssignedDoctor(c).catch((err) => logger.warn({ err }, 'Doctor follow-up alert failed'));
      }
      res.status(201).json({ message: messageView(message) });
    } catch (err) {
      next(err);
    }
  },

  // ── Doctor ────────────────────────────────────────────────────────────────

  /** GET /providers/chats: messages waiting for any doctor, and this doctor's open chats. */
  async listForDoctor(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const doctorId = req.user!.id;
      const rows = await prisma.chatConversation.findMany({
        where: { status: 'open', OR: [{ doctor_id: null }, { doctor_id: doctorId }] },
        orderBy: { last_message_at: 'desc' },
        take: 100,
        include: {
          patient: { select: { id: true, name: true } },
          messages: { where: { sender: 'patient' }, ...lastMessageSelect },
        },
      });
      const card = (c: (typeof rows)[number]) => ({
        id: c.id,
        patient: { id: c.patient.id, name: c.patient.name || 'Patient' },
        preview: c.messages[0]?.body.slice(0, 140) ?? '',
        created_at: c.created_at,
        last_message_at: c.last_message_at,
        unread: hasUnreadForDoctor(c),
      });
      res.status(200).json({
        waiting: rows.filter((c) => !c.doctor_id).map(card),
        mine: rows.filter((c) => c.doctor_id === doctorId).map(card),
      });
    } catch (err) {
      next(err);
    }
  },

  /** GET /providers/chats/:id: her summary at the top, then the chat. Closed or taken chats are not shown. */
  async getForDoctor(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const doctorId = req.user!.id;
      const c = await prisma.chatConversation.findUnique({
        where: { id: req.params.id as string },
        include: { patient: { select: { id: true, name: true } }, messages: { orderBy: { created_at: 'asc' } } },
      });
      if (!c || c.status !== 'open') throw new NotFoundError('This chat is closed or no longer available');
      if (c.doctor_id && c.doctor_id !== doctorId) throw new ForbiddenError('Another doctor has taken this chat');
      ensureSummary(c);
      if (c.doctor_id === doctorId && (hasUnreadForDoctor(c) || c.doctor_notified_at)) {
        await prisma.chatConversation.update({ where: { id: c.id }, data: { doctor_read_at: new Date(), doctor_notified_at: null } });
      }
      res.status(200).json({
        conversation: {
          id: c.id,
          status: c.status,
          assigned_to_me: c.doctor_id === doctorId,
          patient: { id: c.patient.id, name: c.patient.name || 'Patient' },
          facts: await patientFacts(c.patient_id),
          summary: c.summary,
          messages: c.messages.map(messageView),
        },
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /providers/chats/:id/messages: the first doctor to reply takes the chat. */
  async replyAsDoctor(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const doctorId = req.user!.id;
      const id = req.params.id as string;
      const now = new Date();
      // Take it if nobody has (one conditional update, so two doctors can't both win)
      await prisma.chatConversation.updateMany({
        where: { id, status: 'open', doctor_id: null },
        data: { doctor_id: doctorId, assigned_at: now },
      });
      const c = await prisma.chatConversation.findUnique({ where: { id } });
      if (!c || c.status !== 'open') throw new NotFoundError('This chat is closed or no longer available');
      if (c.doctor_id !== doctorId) throw new ConflictError('Another doctor has already replied to this patient');
      const [message] = await prisma.$transaction([
        prisma.chatMessage.create({ data: { conversation_id: id, sender: 'doctor', doctor_id: doctorId, body: req.body.body, created_at: now } }),
        prisma.chatConversation.update({
          where: { id },
          data: { last_message_at: now, last_doctor_message_at: now, doctor_read_at: now, doctor_notified_at: null },
        }),
      ]);
      // A notification on her devices straight away (her phone hides it if she has this chat open).
      // Then WhatsApp/SMS only if the push did not reach her and she isn't on the app; if the push did reach
      // her, the minute job sends the paid fallback only if the reply is still unread after PUSH_GRACE_MINUTES.
      void pushToPatient(c.patient_id, PUSH_TEXT.patientReply(id))
        .catch(() => 0)
        .then(() => notifyPatientOfReply(id, now))
        .catch((err) => logger.warn({ err }, 'Patient reply alert failed'));
      res.status(201).json({ message: messageView(message) });
    } catch (err) {
      next(err);
    }
  },

  /** POST /providers/chats/:id/close: her request is resolved; the chat goes read-only and leaves the doctor's list. */
  async closeAsDoctor(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const doctorId = req.user!.id;
      const id = req.params.id as string;
      const now = new Date();
      const { count } = await prisma.chatConversation.updateMany({
        where: { id, status: 'open', doctor_id: doctorId },
        data: { status: 'closed', closed_at: now, last_message_at: now },
      });
      if (!count) throw new NotFoundError('Only the doctor on this chat can close it');
      await prisma.chatMessage.create({ data: { conversation_id: id, sender: 'system', body: CLOSED_MESSAGE, created_at: now } });
      res.status(200).json({ status: 'closed' });
    } catch (err) {
      next(err);
    }
  },
};
