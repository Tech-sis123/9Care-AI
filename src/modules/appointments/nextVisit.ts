import { randomUUID } from 'crypto';
import { Response, NextFunction } from 'express';
import { z } from 'zod';
import prisma from '../../config/prisma';
import { AuthRequest } from '../../utils/types';
import { NotFoundError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { termiiService } from '../../services/termii';
import { isSmsPhone } from '../../utils/contact';

const SLOT_MINUTES = 30;
const LAGOS_OFFSET_HOURS = 1; // West Africa Time, no daylight saving

/** Book next visit: 1, 2 or 4 weeks (the drop-down) or any number of weeks or days typed in. */
export const nextVisitSchema = z
  .object({
    weeks: z.coerce.number().int().min(1).max(20).optional(),
    days: z.coerce.number().int().min(1).max(140).optional(),
    /** Clinic time, Lagos ("09:00" by default) */
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must look like 09:00')
      .default('09:00'),
  })
  .refine((d) => (d.weeks != null) !== (d.days != null), { message: 'Choose weeks or days', path: ['weeks'] });

/** The visit date: today (Lagos) plus the interval, at the given Lagos time. */
export function nextVisitDate(input: { weeks?: number; days?: number; time: string }, now = new Date()): Date {
  const addDays = input.weeks != null ? input.weeks * 7 : input.days!;
  const lagosNow = new Date(now.getTime() + LAGOS_OFFSET_HOURS * 3600 * 1000);
  const [h, m] = input.time.split(':').map(Number);
  return new Date(
    Date.UTC(lagosNow.getUTCFullYear(), lagosNow.getUTCMonth(), lagosNow.getUTCDate() + addDays, h - LAGOS_OFFSET_HOURS, m)
  );
}

const visitLabel = (d: Date) =>
  d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Lagos' });

/**
 * POST /providers/patients/:id/next-visit
 * The doctor books her next clinic visit. If she already has an upcoming visit it is moved
 * (she has one next visit at a time); she can still reschedule it from her home screen.
 */
export async function bookNextVisit(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const doctorId = req.user!.id;
    const patientId = req.params.id as string;
    const patient = await prisma.patient.findUnique({ where: { id: patientId }, select: { id: true, name: true, phone_number: true } });
    if (!patient) throw new NotFoundError('Patient not found');

    const start = nextVisitDate(req.body);
    const end = new Date(start.getTime() + SLOT_MINUTES * 60 * 1000);
    const upcoming = await prisma.appointment.findFirst({
      where: { patient_id: patientId, status: 'booked', slot_start: { gte: new Date() } },
      orderBy: { slot_start: 'asc' },
    });

    const appointment = upcoming
      ? await prisma.appointment.update({ where: { id: upcoming.id }, data: { slot_start: start, slot_end: end, doctor_id: doctorId } })
      : await prisma.appointment.create({
          data: { patient_id: patientId, doctor_id: doctorId, slot_start: start, slot_end: end, status: 'booked', idempotency_key: randomUUID() },
        });

    await prisma.auditLog.create({
      data: {
        actor_type: 'doctor',
        actor_id: doctorId,
        action: upcoming ? 'next_visit_moved' : 'next_visit_booked',
        resource_type: 'appointment',
        resource_id: appointment.id,
        before: (upcoming as any) ?? null,
        after: appointment as any,
      },
    });

    // Tell her the date (no clinical details)
    if (isSmsPhone(patient.phone_number)) {
      termiiService
        .sendSMS({
          to: patient.phone_number,
          sms: `9Care AI: Your next clinic visit is on ${visitLabel(start)}. You can see it on your 9Care home screen and reschedule it there if you need to.`,
        })
        .catch((err) => logger.warn({ err, patientId }, 'Next visit SMS failed'));
    }

    res.status(upcoming ? 200 : 201).json({ appointment, moved: !!upcoming });
  } catch (err) {
    next(err);
  }
}
