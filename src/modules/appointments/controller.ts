import { Response, NextFunction } from 'express';
import prisma from '../../config/prisma';
import { redis } from '../../config/redis';
import { AuthRequest } from '../../utils/types';
import { NotFoundError, ConflictError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { notifyDoctorOfAppointment } from '../../services/appointmentNotify';

// Clinic hours: 8:00 to 16:00 (30-minute slots)
const CLINIC_START_HOUR = 8;
const CLINIC_END_HOUR = 16;
const SLOT_DURATION_MIN = 30;

export const appointmentsController = {
  /**
   * GET /appointments/available?date=YYYY-MM-DD&doctor_id=...
   * Returns 30-minute slots not yet booked.
   */
  async getAvailableSlots(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { date, doctor_id } = req.query as { date: string; doctor_id: string };

      const dayStart = new Date(`${date}T00:00:00`);
      const dayEnd = new Date(`${date}T23:59:59`);

      // Get existing bookings for this doctor on this date
      const existing = await prisma.appointment.findMany({
        where: {
          doctor_id,
          slot_start: { gte: dayStart, lte: dayEnd },
          status: { in: ['booked', 'completed'] },
        },
        select: { slot_start: true },
      });

      const bookedStarts = new Set(existing.map((a: { slot_start: Date }) => a.slot_start.toISOString()));

      // Generate all possible slots
      const slots = [];
      for (let hour = CLINIC_START_HOUR; hour < CLINIC_END_HOUR; hour++) {
        for (let min = 0; min < 60; min += SLOT_DURATION_MIN) {
          const slotStart = new Date(`${date}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`);
          const slotEnd = new Date(slotStart.getTime() + SLOT_DURATION_MIN * 60 * 1000);

          if (!bookedStarts.has(slotStart.toISOString())) {
            slots.push({
              slot_start: slotStart.toISOString(),
              slot_end: slotEnd.toISOString(),
              available: true,
            });
          }
        }
      }

      res.status(200).json({ date, doctor_id, slots });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /appointments — book an appointment.
   * Requires Idempotency-Key header.
   */
  async createAppointment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      const { doctor_id, slot_start } = req.body;

      // Idempotency check
      const idempotencyKey = req.headers['idempotency-key'] as string;
      if (!idempotencyKey) {
        res.status(400).json({ error: 'Idempotency-Key header is required' });
        return;
      }

      const cacheKey = `idempotency:appointment:${idempotencyKey}`;
      const cached = await redis.get(cacheKey);
      if (cached) {
        res.status(200).json(JSON.parse(cached));
        return;
      }

      // Patients book only their first clinic visit; after that the clinic books her visits
      // and she can reschedule them (PATCH /appointments/:id/reschedule)
      const earlier = await prisma.appointment.findFirst({
        where: { patient_id: patientId, status: { in: ['booked', 'completed'] } },
        select: { id: true },
      });
      if (earlier) {
        throw new ConflictError('Your clinic books your next visits. You can reschedule your upcoming visit from your home screen.');
      }

      const slotStartDate = new Date(slot_start);
      const slotEndDate = new Date(slotStartDate.getTime() + SLOT_DURATION_MIN * 60 * 1000);

      // Automatically assign to the doctor assigned to this day of week if configured (e.g. Monday -> Dr. Delight)
      const dayName = slotStartDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Africa/Lagos' });
      const dayDoctor = await prisma.doctor.findFirst({
        where: { clinic_days: { has: dayName } },
        select: { id: true },
      });
      const effectiveDoctorId = dayDoctor ? dayDoctor.id : doctor_id;

      // Check for conflicts
      const conflict = await prisma.appointment.findFirst({
        where: {
          doctor_id: effectiveDoctorId,
          slot_start: slotStartDate,
          status: { in: ['booked', 'completed'] },
        },
      });

      if (conflict) {
        throw new ConflictError('This time slot is already booked');
      }

      const appointment = await prisma.appointment.create({
        data: {
          patient_id: patientId,
          doctor_id: effectiveDoctorId,
          slot_start: slotStartDate,
          slot_end: slotEndDate,
          status: 'booked',
          idempotency_key: idempotencyKey,
        },
      });

      // Audit log
      await prisma.auditLog.create({
        data: {
          actor_type: 'patient',
          actor_id: patientId,
          action: 'appointment_booked',
          resource_type: 'appointment',
          resource_id: appointment.id,
          before: null,
          after: appointment as any,
        },
      });

      // Send SSE Booking Alert to the Doctor
      const patient = await prisma.patient.findUnique({
        where: { id: patientId },
        select: { name: true },
      });

      const alertPayload = {
        id: `booking-${appointment.id}`,
        type: 'booking',
        patient_name: patient?.name || 'A patient',
        message: `New booking for ${slotStartDate.toLocaleDateString()} at ${slotStartDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        timestamp: new Date().toISOString(),
      };

      const alertJson = JSON.stringify(alertPayload);
      
      // Notify all doctors in the clinic
      const doctors = await prisma.doctor.findMany({ select: { id: true } });
      for (const doc of doctors) {
        await redis.lpush(`doctor:${doc.id}:active_alerts`, alertJson);
        await redis.ltrim(`doctor:${doc.id}:active_alerts`, 0, 49);
        await redis.publish(`doctor:${doc.id}:alerts`, alertJson);
      }

      const responsePayload = { appointment };
      await redis.set(cacheKey, JSON.stringify(responsePayload), 'EX', 86400);

      // Asynchronously notify doctor via WhatsApp / SMS / Email (non-blocking)
      notifyDoctorOfAppointment({
        appointmentId: appointment.id,
        patientId,
        doctorId: effectiveDoctorId,
        slotStart: slotStartDate,
        isReschedule: false,
      }).catch(err => logger.error({ err, appointmentId: appointment.id }, 'Background doctor appointment notification failed'));

      res.status(201).json(responsePayload);
    } catch (err) {
      next(err);
    }
  },

  /**
   * PATCH /appointments/:id/reschedule
   */
  async reschedule(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const id = req.params.id as string;
      const { slot_start } = req.body;

      const existing = await prisma.appointment.findUnique({ where: { id } });
      if (!existing) {
        throw new NotFoundError('Appointment not found');
      }

      const newSlotStart = new Date(slot_start);
      const newSlotEnd = new Date(newSlotStart.getTime() + SLOT_DURATION_MIN * 60 * 1000);

      // Automatically assign to doctor assigned to this day of week if configured
      const dayName = newSlotStart.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Africa/Lagos' });
      const dayDoctor = await prisma.doctor.findFirst({
        where: { clinic_days: { has: dayName } },
        select: { id: true },
      });
      const effectiveDoctorId = dayDoctor ? dayDoctor.id : existing.doctor_id;

      // Check for conflicts at new time
      const conflict = await prisma.appointment.findFirst({
        where: {
          doctor_id: effectiveDoctorId,
          slot_start: newSlotStart,
          status: { in: ['booked', 'completed'] },
          id: { not: id },
        },
      });

      if (conflict) {
        throw new ConflictError('The new time slot is already booked');
      }

      const updated = await prisma.appointment.update({
        where: { id },
        data: {
          doctor_id: effectiveDoctorId,
          slot_start: newSlotStart,
          slot_end: newSlotEnd,
        },
      });

      // Audit log
      await prisma.auditLog.create({
        data: {
          actor_type: req.user!.type,
          actor_id: req.user!.id,
          action: 'appointment_rescheduled',
          resource_type: 'appointment',
          resource_id: id,
          before: { slot_start: existing.slot_start, slot_end: existing.slot_end },
          after: { slot_start: newSlotStart, slot_end: newSlotEnd },
        },
      });

      // Asynchronously notify doctor of reschedule via WhatsApp / SMS / Email (non-blocking)
      notifyDoctorOfAppointment({
        appointmentId: updated.id,
        patientId: existing.patient_id,
        doctorId: effectiveDoctorId,
        slotStart: newSlotStart,
        isReschedule: true,
      }).catch(err => logger.error({ err, appointmentId: updated.id }, 'Background doctor appointment reschedule notification failed'));

      res.status(200).json({ appointment: updated });
    } catch (err) {
      next(err);
    }
  },

  /**
   * DELETE /appointments/:id — cancel
   */
  async cancel(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const id = req.params.id as string;

      const existing = await prisma.appointment.findUnique({ where: { id } });
      if (!existing) {
        throw new NotFoundError('Appointment not found');
      }

      const updated = await prisma.appointment.update({
        where: { id },
        data: { status: 'cancelled' },
      });

      // Audit log
      await prisma.auditLog.create({
        data: {
          actor_type: req.user!.type,
          actor_id: req.user!.id,
          action: 'appointment_cancelled',
          resource_type: 'appointment',
          resource_id: id,
          before: { status: existing.status },
          after: { status: 'cancelled' },
        },
      });

      res.status(200).json({ appointment: updated });
    } catch (err) {
      next(err);
    }
  },
};
