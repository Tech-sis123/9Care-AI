import { Router } from 'express';
import { providersController } from './controller';
import { whatsappConnectionController } from './whatsappConnection';
import { authenticate } from '../../middleware/auth';
import { rbac } from '../../middleware/rbac';
import { validate } from '../../middleware/validate';
import { validateLenient } from '../../middleware/validateLenient';
import {
  queueQuerySchema,
  visitNotesSchema,
  visitIdParamSchema,
  askQuestionSchema,
  doctorPregnancyUpdateSchema,
  updateDoctorProfileSchema,
  doctorSendSmsSchema,
  smsJobIdParamSchema,
} from './schemas';
import { patientIdParamSchema } from '../symptoms/schemas';
import { bookNextVisit, nextVisitSchema } from '../appointments/nextVisit';

const router = Router();

// Doctor profile (current authenticated doctor)
router.get(
  '/me',
  authenticate,
  rbac('doctor', 'department_head'),
  providersController.getMe
);

router.patch(
  '/me',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(updateDoctorProfileSchema),
  providersController.updateMe
);

// List all doctors (for patients selecting who to book with)
router.get(
  '/',
  authenticate,
  rbac('patient', 'doctor', 'department_head'),
  providersController.listDoctors
);

// Doctor queue
router.get(
  '/queue',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(queueQuerySchema, 'query'),
  providersController.getQueue
);

// Search / list patients (doctor-accessible)
router.get(
  '/patients',
  authenticate,
  rbac('doctor', 'department_head'),
  providersController.searchPatients
);

// Full patient detail for doctor
router.get(
  '/patients/:id',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(patientIdParamSchema, 'params'),
  providersController.getPatientDetail
);

// Patient summary (mounted here but uses patient ID)
router.get(
  '/patients/:id/summary',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(patientIdParamSchema, 'params'),
  providersController.getPatientSummary
);

// Doctor updates index pregnancy / booking investigations
// Book next visit (1, 2 or 4 weeks, or any number of weeks/days)
router.post(
  '/patients/:id/next-visit',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(patientIdParamSchema, 'params'),
  validate(nextVisitSchema),
  bookNextVisit
);

router.patch(
  '/patients/:id/pregnancy',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(patientIdParamSchema, 'params'),
  // One bad value is dropped (and reported back) instead of rejecting the whole save
  validateLenient(doctorPregnancyUpdateSchema),
  providersController.updatePatientPregnancy
);

// Visit notes
router.post(
  '/visits/:id/notes',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(visitIdParamSchema, 'params'),
  validate(visitNotesSchema),
  providersController.createVisitNotes
);

// Ask AI
router.post(
  '/ask',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(askQuestionSchema),
  providersController.askAI
);

// Doctor send SMS to all or selected patients
router.post(
  '/sms',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(doctorSendSmsSchema),
  providersController.sendPatientSms
);

// Live per-number status of a doctor SMS broadcast
router.get(
  '/sms/:jobId',
  authenticate,
  rbac('doctor', 'department_head'),
  validate(smsJobIdParamSchema, 'params'),
  providersController.getSmsJob
);

// Link the clinic WhatsApp by scanning a QR code
router.get(
  '/whatsapp',
  authenticate,
  rbac('doctor', 'department_head'),
  whatsappConnectionController.status
);

router.post(
  '/whatsapp/connect',
  authenticate,
  rbac('doctor', 'department_head'),
  whatsappConnectionController.connect
);

router.post(
  '/whatsapp/logout',
  authenticate,
  rbac('doctor', 'department_head'),
  whatsappConnectionController.logout
);

export default router;
