/**
 * 9Care AI — Symptom Controller + Danger Alert Pipeline
 *
 * CLINICAL SAFETY CRITICAL CODE
 *
 * POST /symptoms fires the alert pipeline when danger signs are detected:
 * 1. Write danger_alerts row to Postgres
 * 2. Look up patient's primary_doctor_id (fallback to on_call_doctor_id)
 * 3. Send SMS to patient AND doctor via Termii (in same handler — 60s SLA)
 * 4. Send WhatsApp to patient AND doctor via Meta API (same handler)
 * 5. Update sms_sent_at and whatsapp_sent_at on the alert row
 * 6. LPUSH doctor:{doctorId}:active_alerts + LTRIM 0 19
 * 7. PUBLISH doctor:{doctorId}:alerts for SSE listeners
 * 8. Return red-alert payload to patient
 */

import { Request, Response, NextFunction } from 'express';
import prisma from '../../config/prisma';
import { redis } from '../../config/redis';
import { detectDangerSigns } from './dangerDetection';
import { termiiService } from '../../services/termii';
import { whatsappService } from '../../services/whatsapp';
import { AuthRequest } from '../../utils/types';
import { NotFoundError, ConflictError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { calculateEGAWeeks } from '../../services/ega-calculator';
import { isSmsPhone } from '../../utils/contact';
import { whatsappRecipient } from '../../services/whatsappContact';
import { buildRiskInput } from '../risk/inputs';
import { doctorAlertText, patientAlertText } from './alertText';

export const symptomsController = {
  /**
   * POST /symptoms
   * Log symptoms, run danger detection, fire alert pipeline if triggered.
   * Requires Idempotency-Key header.
   */
  async logSymptoms(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      const { symptoms } = req.body;

      // ─── Idempotency check ──────────────────────────────────
      const idempotencyKey = req.headers['idempotency-key'] as string;
      if (!idempotencyKey) {
        res.status(400).json({ error: 'Idempotency-Key header is required' });
        return;
      }

      const cacheKey = `idempotency:symptoms:${idempotencyKey}`;
      const cached = await redis.get(cacheKey);
      if (cached) {
        res.status(200).json(JSON.parse(cached));
        return;
      }

      // ─── Fetch patient + pregnancy context ──────────────────
      const patient = await prisma.patient.findUnique({
        where: { id: patientId },
        include: {
          pregnancies: { orderBy: { id: 'desc' }, take: 1 },
          risk_assessments: { orderBy: { created_at: 'desc' }, take: 1, select: { tier: true } },
          intake_responses: { select: { question_key: true, answer: true } },
        },
      });

      if (!patient) {
        throw new NotFoundError('Patient not found');
      }

      const pregnancy = patient.pregnancies[0] || null;
      const egaWeeks = pregnancy?.lmp_date
        ? calculateEGAWeeks(new Date(pregnancy.lmp_date))
        : null;

      // ─── Persist symptom records ────────────────────────────
      const symptomRecords = await Promise.all(
        symptoms.map((s: any) =>
          prisma.symptom.create({
            data: {
              patient_id: patientId,
              symptom_key: s.symptom_key,
              severity: s.severity,
              notes: s.notes || null,
            },
          })
        )
      );

      // ─── Danger sign detection ──────────────────────────────
      const dangerResult = detectDangerSigns(symptoms, {
        bp_systolic: pregnancy?.booking_bp_systolic ?? null,
        bp_diastolic: pregnancy?.booking_bp_diastolic ?? null,
        ega_weeks: egaWeeks,
      });

      let alertPayload: any = null;

      if (dangerResult.is_danger) {
        // ─── ALERT PIPELINE ─────────────────────────────────
        logger.warn(
          { patientId, triggers: dangerResult.triggers.map((t) => t.trigger_key) },
          '🚨 DANGER SIGNS DETECTED — firing alert pipeline'
        );

        // Step 1: Determine target doctor
        let doctorId = patient.primary_doctor_id;

        // Fallback: if no primary doctor, route to on-call doctor
        if (!doctorId) {
          const systemConfig = await prisma.systemConfig.findFirst();
          doctorId = systemConfig?.on_call_doctor_id || null;
          if (!doctorId) {
            logger.error({ patientId }, 'No primary or on-call doctor — alert unrouted');
          }
        }

        // Step 2: Create danger alert row
        const dangerAlert = await prisma.dangerAlert.create({
          data: {
            patient_id: patientId,
            doctor_id: doctorId,
            triggers: dangerResult.triggers.map((t) => ({
              key: t.trigger_key,
              description: t.description,
            })),
            severity: 'critical',
            status: 'open',
          },
        });

        // Step 3 & 4: Send SMS + WhatsApp to patient and doctor (in parallel, same handler)
        let smsSentAt: Date | null = null;
        let whatsappSentAt: Date | null = null;

        // Who gets the doctor alert: her doctor (or the on-call doctor); if neither is set, every doctor with a phone
        let doctorPhones: string[] = [];
        if (doctorId) {
          const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } });
          if (doctor?.phone_number) doctorPhones = [doctor.phone_number];
        } else {
          const doctors = await prisma.doctor.findMany({ select: { phone_number: true } });
          doctorPhones = doctors.map((d) => d.phone_number).filter((p): p is string => !!p);
        }

        const triggerDescriptions = dangerResult.triggers.map((t) => t.description);
        // The patient gets plain instructions; the doctor gets the clinical details and her history
        const patientMsg = patientAlertText(symptoms.map((s: any) => s.symptom_key));
        const doctorMsg = doctorAlertText({
          name: patient.name,
          phone: patient.phone_number,
          age: patient.age,
          egaWeeks,
          symptoms,
          triggers: triggerDescriptions,
          input: buildRiskInput(patient, pregnancy, patient.intake_responses),
          riskTier: patient.risk_assessments[0]?.tier ?? null,
        });

        try {
          // Send SMS to patient
          await termiiService.sendSMS({ to: patient.phone_number, sms: patientMsg });
          smsSentAt = new Date();
        } catch (err) {
          logger.error({ err, patientId }, 'Failed to send patient SMS alert');
        }

        // Her WhatsApp number if she gave one; none if she withdrew consent (the SMS above still goes)
        const patientWhatsapp = whatsappRecipient(patient);
        if (patientWhatsapp) {
          try {
            await whatsappService.sendMessage({ to: patientWhatsapp, message: patientMsg });
            whatsappSentAt = new Date();
          } catch (err) {
            logger.error({ err, patientId }, 'Failed to send patient WhatsApp alert');
          }
        }

        for (const doctorPhone of doctorPhones.filter((p) => isSmsPhone(p))) {
          try {
            await termiiService.sendSMS({ to: doctorPhone, sms: doctorMsg });
          } catch (err) {
            logger.error({ err, patientId }, 'Failed to send doctor SMS alert');
          }
          try {
            await whatsappService.sendMessage({ to: doctorPhone, message: doctorMsg });
          } catch (err) {
            logger.error({ err, patientId }, 'Failed to send doctor WhatsApp alert');
          }
        }

        // Step 5: Update timestamps on alert row
        await prisma.dangerAlert.update({
          where: { id: dangerAlert.id },
          data: {
            sms_sent_at: smsSentAt,
            whatsapp_sent_at: whatsappSentAt,
          },
        });

        // Step 6: Push to Redis list for doctor
        if (doctorId) {
          const minimalAlert = JSON.stringify({
            alert_id: dangerAlert.id,
            patient_id: patientId,
            patient_name: patient.name || 'Unknown',
            patient_phone: patient.phone_number,
            triggers: dangerResult.triggers.map((t) => t.trigger_key),
            severity: 'critical',
            created_at: dangerAlert.created_at,
          });

          await redis.lpush(`doctor:${doctorId}:active_alerts`, minimalAlert);
          await redis.ltrim(`doctor:${doctorId}:active_alerts`, 0, 19);

          // Step 7: Publish for SSE listeners
          await redis.publish(`doctor:${doctorId}:alerts`, minimalAlert);
        }

        // Step 8: Build red-alert response payload
        alertPayload = {
          alert_id: dangerAlert.id,
          severity: 'critical',
          triggers: dangerResult.triggers,
          message: 'DANGER SIGNS DETECTED. Your doctor has been notified. Please proceed to the hospital immediately.',
        };

        // Audit log
        await prisma.auditLog.create({
          data: {
            actor_type: 'system',
            actor_id: 'danger_detection',
            action: 'danger_alert_created',
            resource_type: 'danger_alert',
            resource_id: dangerAlert.id,
            before: null,
            after: {
              patient_id: patientId,
              doctor_id: doctorId,
              triggers: dangerResult.triggers as any,
              sms_sent: !!smsSentAt,
              whatsapp_sent: !!whatsappSentAt,
            },
          },
        });
      }

      const responsePayload = {
        symptoms: symptomRecords.map((s) => ({
          id: s.id,
          symptom_key: s.symptom_key,
          severity: s.severity,
          reported_at: s.reported_at,
        })),
        danger_alert: alertPayload,
      };

      // Cache idempotency response for 24 hours
      await redis.set(cacheKey, JSON.stringify(responsePayload), 'EX', 86400);

      res.status(201).json(responsePayload);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /patients/:id/symptoms?range=30d
   * Symptom timeline for a patient.
   */
  async getSymptomTimeline(req: Request, res: Response, next: NextFunction) {
    try {
      const id = req.params.id as string;
      const range = (req.query.range as string) || '30d';
      const days = parseInt(range.replace('d', ''), 10) || 30;

      const since = new Date();
      since.setDate(since.getDate() - days);

      const symptoms = await prisma.symptom.findMany({
        where: {
          patient_id: id,
          reported_at: { gte: since },
        },
        orderBy: { reported_at: 'desc' },
      });

      res.status(200).json({ symptoms });
    } catch (err) {
      next(err);
    }
  },
};
