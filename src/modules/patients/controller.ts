import { Response, NextFunction } from 'express';
import prisma from '../../config/prisma';
import { AuthRequest } from '../../utils/types';
import { NotFoundError, ValidationError } from '../../utils/errors';
import {
  DELIVERY_COMPLICATIONS,
  DELIVERY_PROMPT_FROM_WEEK,
  deliveryDateFromString,
  deliverySummary,
  lagosDateString,
  pregnancyStartDate,
} from '../../utils/delivery';
import { hasLessonContent, isLessonVisible, moduleStages, visibleStages } from '../education/stages';
import { calculateEDD, calculateEGAWeeks, calculateEGADetailed } from '../../services/ega-calculator';
import { logger } from '../../utils/logger';
import { aiService } from '../../services/ai';
import { doctorDraft, isUrgentQuestion, relatedLessons, type LessonLink } from '../../services/aiFollowUp';
import { recordPatientSiteVisit } from '../../services/site-visits';
import { isUsableEmail } from '../../utils/contact';
import { whatsappContact, whatsappStatus } from '../../services/whatsappContact';
import { env } from '../../config/env';
import { CURRENT_TUTORIAL_VERSION, tutorialStatus } from '../../utils/tutorial';
import { humanizeSymptom } from '../../services/summary-generator';
import { ageOn, parseDateOfBirth, refreshedAge } from '../../utils/dateOfBirth';

/** Updates the stored age once her birthday has passed (age is read by the risk engine and doctors). */
async function keepAgeCurrent(patient: { id: string; date_of_birth: Date | null; age: number | null }) {
  const age = refreshedAge(patient);
  if (age == null) return;
  patient.age = age;
  await prisma.patient.update({ where: { id: patient.id }, data: { age } }).catch((err) => {
    logger.warn({ err, patientId: patient.id }, 'Failed to update age from date of birth');
  });
}

/** Ask for her date of birth when the app has neither it nor her age (e.g. older accounts). */
const needsDateOfBirth = (patient: { date_of_birth: Date | null; age: number | null }) =>
  !patient.date_of_birth && patient.age == null;

export const patientsController = {
  /**
   * POST /patients/profile — create or update biodata
   */
  async upsertProfile(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      const data = req.body;

      const before = await prisma.patient.findUnique({ where: { id: patientId } });
      if (!before) throw new NotFoundError('Patient not found');

      // Only set defined fields so partial updates never wipe columns with undefined
      const dataUpdate: Record<string, unknown> = {};
      if (data.name != null) dataUpdate.name = data.name;
      if (data.date_of_birth) {
        const dob = parseDateOfBirth(data.date_of_birth)!;
        dataUpdate.date_of_birth = dob;
        dataUpdate.age = ageOn(dob);
      } else if (data.age != null && !before.date_of_birth) {
        dataUpdate.age = data.age;
      }
      if (data.education_level !== undefined) dataUpdate.education_level = data.education_level;
      if (data.occupation !== undefined) dataUpdate.occupation = data.occupation;
      if (data.marital_status !== undefined) dataUpdate.marital_status = data.marital_status;
      if (data.address !== undefined) dataUpdate.address = data.address;
      if (data.religion !== undefined) dataUpdate.religion = data.religion;
      if (data.ethnicity !== undefined) dataUpdate.ethnicity = data.ethnicity;
      if (data.language_preference !== undefined) dataUpdate.language_preference = data.language_preference;
      if (data.emergency_contact_name !== undefined) {
        dataUpdate.emergency_contact_name = data.emergency_contact_name;
      }
      if (data.emergency_contact_relationship !== undefined) {
        dataUpdate.emergency_contact_relationship = data.emergency_contact_relationship;
      }
      if (data.emergency_contact_phone !== undefined) {
        dataUpdate.emergency_contact_phone = data.emergency_contact_phone;
      }

      const patient = await prisma.patient.update({
        where: { id: patientId },
        data: dataUpdate,
      });

      // Audit log in the background: she should not wait for it on a slow network
      prisma.auditLog
        .create({
          data: {
            actor_type: 'patient',
            actor_id: patientId,
            action: 'profile_updated',
            resource_type: 'patient',
            resource_id: patientId,
            before: before as any,
            after: patient as any,
          },
        })
        .catch((err) => logger.warn({ err, patientId }, 'profile audit log failed'));

      const { password_hash: _pw, ...safePatient } = patient;
      res.status(200).json({ patient: safePatient, dropped_fields: res.locals?.droppedFields ?? [] });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /patients/pregnancy — create or update the latest pregnancy record
   */
  async createPregnancy(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      const data = req.body;

      const hasLmp = data.lmp_date && !isNaN(Date.parse(data.lmp_date));
      const lmpDate = hasLmp ? new Date(data.lmp_date) : null;
      const eddComputed = lmpDate ? calculateEDD(lmpDate) : undefined;
      const currentEgaWeeks = lmpDate ? calculateEGAWeeks(lmpDate) : undefined;

      const ussDate =
        data.uss_date && !isNaN(Date.parse(data.uss_date)) ? new Date(data.uss_date) : undefined;

      const payload = {
        ...(lmpDate ? { lmp_date: lmpDate, edd_computed: eddComputed, current_ega_weeks: currentEgaWeeks } : {}),
        ...(data.booking_weight != null ? { booking_weight: data.booking_weight } : {}),
        ...(data.booking_height != null ? { booking_height: data.booking_height } : {}),
        ...(data.booking_bp_systolic != null ? { booking_bp_systolic: data.booking_bp_systolic } : {}),
        ...(data.booking_bp_diastolic != null ? { booking_bp_diastolic: data.booking_bp_diastolic } : {}),
        ...(data.blood_group != null ? { blood_group: data.blood_group } : {}),
        ...(data.genotype != null ? { genotype: data.genotype } : {}),
        ...(data.rhesus != null ? { rhesus: data.rhesus } : {}),
        ...(data.rvd_status != null ? { rvd_status: data.rvd_status } : {}),
        ...(data.vdrl != null ? { vdrl: data.vdrl } : {}),
        ...(data.pcv != null ? { pcv: data.pcv } : {}),
        ...(data.hep_b != null ? { hep_b: data.hep_b } : {}),
        ...(data.malaria_parasite != null ? { malaria_parasite: data.malaria_parasite } : {}),
        ...(data.urinalysis != null ? { urinalysis: data.urinalysis } : {}),
        ...(data.tetanus_history != null ? { tetanus_history: data.tetanus_history } : {}),
        ...(data.ipt_history != null ? { ipt_history: data.ipt_history } : {}),
        ...(ussDate ? { uss_date: ussDate } : {}),
        ...(data.uss_ega_weeks != null ? { uss_ega_weeks: data.uss_ega_weeks } : {}),
        ...(data.uss_notes != null ? { uss_notes: data.uss_notes } : {}),
        ...(data.booked_anc != null ? { booked_anc: data.booked_anc } : {}),
        ...(data.booked_anc_facility != null ? { booked_anc_facility: data.booked_anc_facility } : {}),
        ...(data.booking_ga_weeks != null ? { booking_ga_weeks: data.booking_ga_weeks } : {}),
        ...(data.gravidity != null ? { gravidity: data.gravidity } : {}),
        ...(data.parity != null ? { parity: data.parity } : {}),
      };

      const existing = await prisma.pregnancy.findFirst({
        where: { patient_id: patientId },
        orderBy: { id: 'desc' },
      });

      let pregnancy;
      if (existing) {
        pregnancy = await prisma.pregnancy.update({
          where: { id: existing.id },
          data: payload,
        });
      } else {
        pregnancy = await prisma.pregnancy.create({
          data: {
            patient_id: patientId,
            ...payload,
          },
        });
      }

      // Audit log in the background: she should not wait for it on a slow network
      prisma.auditLog
        .create({
          data: {
            actor_type: 'patient',
            actor_id: patientId,
            action: existing ? 'pregnancy_updated' : 'pregnancy_created',
            resource_type: 'pregnancy',
            resource_id: pregnancy.id,
            before: existing as any,
            after: pregnancy as any,
          },
        })
        .catch((err) => logger.warn({ err, patientId }, 'pregnancy audit log failed'));

      res.status(existing ? 200 : 201).json({ pregnancy, dropped_fields: res.locals?.droppedFields ?? [] });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /patients/me/visit — the app was opened (load, session restore, or back to the foreground).
   * Moves last_seen_at; counts a new visit only after 30+ minutes away.
   */
  async recordVisit(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const counted = await recordPatientSiteVisit(req.user!.id, req.body?.path || '/');
      res.status(200).json({ counted });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /patients/me/consent: she agreed that her messages and health information
   * are used to improve 9Care AI (shown before her first chat with a doctor or the AI).
   * The first date is kept.
   */
  async giveAiConsent(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      await prisma.patient.updateMany({ where: { id: patientId, ai_consent_at: null }, data: { ai_consent_at: new Date() } });
      const p = await prisma.patient.findUnique({ where: { id: patientId }, select: { ai_consent_at: true } });
      res.status(200).json({ ai_consent_at: p?.ai_consent_at ?? null });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /patients/me/records: what she has reported and done, newest first
   * (symptoms, appointments, health checks).
   */
  async getRecords(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      const [patient, symptoms, appointments, checks] = await Promise.all([
        prisma.patient.findUnique({ where: { id: patientId }, select: { intake_first_submitted_at: true } }),
        prisma.symptom.findMany({ where: { patient_id: patientId }, orderBy: { reported_at: 'desc' }, take: 50 }),
        prisma.appointment.findMany({
          where: { patient_id: patientId },
          orderBy: { slot_start: 'desc' },
          take: 30,
          include: { doctor: { select: { name: true } } },
        }),
        prisma.riskAssessment.findMany({
          where: { patient_id: patientId },
          orderBy: { created_at: 'desc' },
          take: 20,
          select: { id: true, created_at: true },
        }),
      ]);
      const label = (s: string) => {
        const text = humanizeSymptom(s) || s.replace(/_/g, ' ');
        return text.charAt(0).toUpperCase() + text.slice(1);
      };
      res.status(200).json({
        health_profile_submitted_at: patient?.intake_first_submitted_at ?? null,
        symptoms: symptoms.map((s) => ({ id: s.id, name: label(s.symptom_key), severity: s.severity, notes: s.notes, reported_at: s.reported_at })),
        appointments: appointments.map((a) => ({
          id: a.id,
          slot_start: a.slot_start,
          status: a.status,
          doctor_name: a.doctor?.name ?? null,
        })),
        health_checks: checks.map((c) => ({ id: c.id, created_at: c.created_at })),
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /patients/me/tutorial — she finished or skipped the guided tour (both count as seen).
   * Replays from the profile page don't call this, so the first date is kept.
   */
  async markTutorialSeen(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { skipped } = req.body as { skipped: boolean };
      const patient = await prisma.patient.update({
        where: { id: req.user!.id },
        data: { tutorial_seen_at: new Date(), tutorial_skipped: skipped, tutorial_version: CURRENT_TUTORIAL_VERSION },
        select: { tutorial_seen_at: true, tutorial_skipped: true, tutorial_version: true },
      });
      res.status(200).json({ tutorial: patient });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /patients/me — full profile + pregnancy
   */
  async getMe(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;

      const patient = await prisma.patient.findUnique({
        where: { id: patientId },
        include: {
          pregnancies: { orderBy: { id: 'desc' }, take: 1 },
        },
      });

      if (!patient) {
        throw new NotFoundError('Patient not found');
      }
      await keepAgeCurrent(patient);

      // Recompute current EGA dynamically (not shown once she has delivered)
      const pregnancy = patient.pregnancies[0];
      const delivery = deliverySummary(pregnancy);
      let ega = null;
      if (pregnancy?.lmp_date && !delivery.delivered) {
        ega = calculateEGADetailed(new Date(pregnancy.lmp_date));
      }

      const { password_hash: _pw, ...safePatient } = patient as typeof patient & {
        password_hash?: string | null;
      };

      void recordPatientSiteVisit(patientId, '/profile');

      const email = safePatient.email ?? null;

      res.status(200).json({
        ...safePatient,
        has_password: !!_pw,
        email_verified: !!patient.email_verified_at,
        needs_email: !isUsableEmail(email) && !safePatient.username,
        current_ega: ega,
        delivery,
        whatsapp: whatsappStatus(patient),
        needs_date_of_birth: needsDateOfBirth(patient),
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /patients/me/dashboard
   * Returns: current EGA, next appointment, this week's education module
   */
  async getDashboard(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;

      // Fetch patient + pregnancy
      const patient = await prisma.patient.findUnique({
        where: { id: patientId },
        include: {
          pregnancies: { orderBy: { id: 'desc' }, take: 1 },
          risk_assessments: { orderBy: { created_at: 'desc' }, take: 1 },
        },
      });

      if (!patient) {
        throw new NotFoundError('Patient not found');
      }
      await keepAgeCurrent(patient);

      const pregnancy = patient.pregnancies[0] || null;
      const delivery = deliverySummary(pregnancy);
      let currentEga = null;
      let egaWeeks = 0;
      if (pregnancy?.lmp_date && !delivery.delivered) {
        currentEga = calculateEGADetailed(new Date(pregnancy.lmp_date));
        egaWeeks = currentEga.weeks;
      }

      // Next appointment
      const nextAppointment = await prisma.appointment.findFirst({
        where: {
          patient_id: patientId,
          status: 'booked',
          slot_start: { gte: new Date() },
        },
        orderBy: { slot_start: 'asc' },
        include: { doctor: { select: { name: true } } },
      });

      // This week's education module; after delivery, the newest lesson she can see (postpartum first)
      let educationModule;
      if (delivery.delivered) {
        const stages = visibleStages({ egaWeeks: null, postpartum: delivery.postpartum, delivered: true });
        const published = await prisma.educationModule.findMany({
          where: { status: 'published' },
          orderBy: { created_at: 'desc' },
        });
        const visible = published.filter((m) => hasLessonContent(m) && isLessonVisible(m, stages));
        educationModule = visible.find((m) => moduleStages(m).includes('postpartum')) || visible[0] || null;
      } else {
        const thisWeek = await prisma.educationModule.findMany({
          where: {
            week_number: egaWeeks > 0 ? egaWeeks : 6,
            status: 'published',
          },
        });
        educationModule = thisWeek.find(hasLessonContent) ?? null;
      }

      void recordPatientSiteVisit(patientId, '/dashboard');

      const latestRisk = patient.risk_assessments[0] || null;

      res.status(200).json({
        current_ega: currentEga,
        edd: pregnancy?.edd_computed,
        delivery,
        // Ask "Have you delivered?" from 30 weeks until she saves her delivery details
        delivery_prompt: !!pregnancy && !delivery.delivered && !!currentEga && currentEga.weeks >= DELIVERY_PROMPT_FROM_WEEK,
        pregnancy_start: pregnancyStartDate(pregnancy)?.toISOString().slice(0, 10) ?? null,
        next_appointment: nextAppointment
          ? {
              id: nextAppointment.id,
              slot_start: nextAppointment.slot_start,
              slot_end: nextAppointment.slot_end,
              doctor_id: nextAppointment.doctor_id,
              doctor: { name: nextAppointment.doctor?.name },
            }
          : null,
        education_module: educationModule,
        risk: latestRisk
          ? { tier: latestRisk.tier, assessed_at: latestRisk.created_at }
          : null,
        email: patient.email ?? null,
        email_verified: !!patient.email_verified_at,
        username: patient.username ?? null,
        needs_email: !isUsableEmail(patient.email) && !patient.username,
        support_whatsapp: env.SUPPORT_WHATSAPP_NUMBER,
        // Asked after account recovery, at every login, until she saves a WhatsApp number
        whatsapp: whatsappStatus(patient),
        // Older accounts with no age: the dashboard asks for her date of birth
        needs_date_of_birth: needsDateOfBirth(patient),
        // Guided tour: shown once (per tour version) after her health profile is submitted
        tutorial: tutorialStatus(patient),
        last_seen_at: patient.last_seen_at,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /patients/me/delivery
   * Patient records that she has delivered. Can be saved again to correct details.
   */
  async saveDelivery(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      const data = req.body as {
        delivery_date: string;
        had_complications: boolean;
        complications: string[];
        other_complication?: string | null;
        outcome: string;
        mode: string;
      };

      const pregnancy = await prisma.pregnancy.findFirst({
        where: { patient_id: patientId },
        orderBy: { id: 'desc' },
      });
      if (!pregnancy) throw new ValidationError('We could not find your pregnancy record. Please contact your clinic.');

      if (data.delivery_date > lagosDateString()) {
        throw new ValidationError('The date of delivery cannot be in the future');
      }
      const start = pregnancyStartDate(pregnancy);
      if (start && data.delivery_date < start.toISOString().slice(0, 10)) {
        throw new ValidationError('The date of delivery cannot be before the start of your pregnancy');
      }

      const ticked = new Set(data.had_complications ? data.complications : []);
      const complicationFields = Object.fromEntries(DELIVERY_COMPLICATIONS.map((c) => [c.column, ticked.has(c.key)]));

      const updated = await prisma.pregnancy.update({
        where: { id: pregnancy.id },
        data: {
          delivery_date: deliveryDateFromString(data.delivery_date),
          delivery_recorded_at: new Date(),
          delivery_had_complications: data.had_complications,
          ...complicationFields,
          comp_other_details: ticked.has('other') ? data.other_complication || null : null,
          delivery_outcome: data.outcome,
          delivery_mode: data.mode,
        },
      });

      await prisma.auditLog
        .create({
          data: {
            actor_type: 'patient',
            actor_id: patientId,
            action: pregnancy.delivery_date ? 'delivery_updated' : 'delivery_recorded',
            resource_type: 'pregnancy',
            resource_id: pregnancy.id,
            after: { delivery_date: data.delivery_date, outcome: data.outcome, mode: data.mode },
          },
        })
        .catch((err) => logger.warn({ err }, 'Failed to audit delivery'));

      res.status(200).json({ delivery: deliverySummary(updated) });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /patients/me/whatsapp
   * Saves her WhatsApp number (stored as +234…) with consent. Not verified until the code step exists.
   */
  async saveWhatsapp(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { whatsapp_number, source } = req.body as { whatsapp_number: string; source?: 'prompt' | 'profile' };
      const whatsapp = await whatsappContact.saveNumber(req.user!.id, whatsapp_number, source === 'profile' ? 'profile' : 'prompt');
      res.status(200).json({ whatsapp });
    } catch (err) {
      next(err);
    }
  },

  /**
   * DELETE /patients/me/whatsapp/consent
   * She no longer wants WhatsApp messages; nothing is sent to her on WhatsApp after this.
   */
  async withdrawWhatsappConsent(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const whatsapp = await whatsappContact.withdrawConsent(req.user!.id);
      res.status(200).json({ whatsapp });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /patients/me/ask
   * Patient asking the AI a question
   */
  async askAI(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const patientId = req.user!.id;
      const { question, history } = req.body;

      const patient = await prisma.patient.findUnique({
        where: { id: patientId },
        include: {
          pregnancies: { orderBy: { id: 'desc' }, take: 1 },
          symptoms: { orderBy: { reported_at: 'desc' }, take: 5 },
        },
      });

      if (!patient) {
        throw new NotFoundError('Patient not found');
      }

      const responseText = await aiService.answerPatientQuestion(patient, question, { history });

      // Under the answer: a way to reach a doctor (urgent for danger signs) and the clinic's own
      // lessons on the topic. In an emergency she is sent to care, not to a lesson.
      const urgent = isUrgentQuestion(String(question || ''), responseText);
      let lessons: LessonLink[] = [];
      if (!urgent) {
        try {
          const pregnancy = patient.pregnancies[0] || null;
          const delivery = deliverySummary(pregnancy);
          const stages = visibleStages({
            egaWeeks: pregnancy?.lmp_date && !delivery.delivered ? calculateEGAWeeks(new Date(pregnancy.lmp_date)) : null,
            delivered: delivery.delivered,
            postpartum: delivery.delivered ? delivery.postpartum : null,
          });
          const published = await prisma.educationModule.findMany({
            where: { status: 'published' },
            select: { id: true, title: true, content_type: true, video_url: true, audio_url: true, article_url: true, body: true, transcript: true, week_number: true, stage: true },
          });
          lessons = relatedLessons(
            String(question || ''),
            published.filter((m) => hasLessonContent(m) && isLessonVisible(m, stages))
          );
        } catch (err) {
          // Lessons are extra: the answer still goes out
          logger.warn({ err }, 'Could not pick lessons for an AI answer');
        }
      }

      res.status(200).json({
        answer: responseText,
        follow_up: { urgent, doctor_draft: doctorDraft(String(question || '')) },
        lessons,
      });
    } catch (err) {
      next(err);
    }
  },
};
