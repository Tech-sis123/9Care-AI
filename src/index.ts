import express from 'express';
import cors from 'cors';
import pinoHttp from 'pino-http';
import { env } from './config/env';
import { logger } from './utils/logger';
import { errorHandler } from './middleware/errorHandler';
import { requestId } from './middleware/requestId';
import prisma from './config/prisma';
import { redis } from './config/redis';
import { initWhatsApp } from './services/whatsapp';
import { whatsappBot } from './services/whatsappBot';
import { processAppointmentReminders } from './jobs/appointmentReminder';
import { dispatchWeeklyEducation } from './jobs/educationDispatcher';
import { processRetentionSms } from './jobs/retentionSms';

// ─── Route imports ──────────────────────────────────────────
import authRoutes from './modules/auth/routes';
import patientRoutes from './modules/patients/routes';
import intakeRoutes from './modules/intake/routes';
import riskRoutes from './modules/risk/routes';
import symptomRoutes from './modules/symptoms/routes';
import { symptomTimelineRouter } from './modules/symptoms/routes';
import alertRoutes from './modules/alerts/routes';
import appointmentRoutes from './modules/appointments/routes';
import educationRoutes from './modules/education/routes';
import providerRoutes from './modules/providers/routes';
import adminRoutes from './modules/admin/routes';
import { patientChatRoutes, doctorChatRoutes } from './modules/chat/routes';
import { pushRoutes } from './modules/push/routes';
import { processChatNotifications } from './modules/chat/service';

const app = express();

// ─── Global Middleware ──────────────────────────────────────

// Manual preflight handler — Express 5 + path-to-regexp v8 breaks
// app.options('*', cors()), so we catch OPTIONS here before routing.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Idempotency-Key');

  if (req.method === 'OPTIONS') {
    logger.info({ path: req.path }, '✅ Preflight OPTIONS handled');
    res.status(204).end();
    return;
  }
  next();
});

// The default 100 KB is too small for the Clinician Assistant: each follow-up resends the earlier answers
app.use(express.json({ limit: '1mb' }));
app.use(requestId);
app.use(
  pinoHttp({
    logger,
    // Never write login tokens or cookies to the logs: anyone who can read the
    // logs could reuse them to act as that doctor or patient.
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
      ],
      censor: '[redacted]',
    },
  })
);

// ─── Health Check ───────────────────────────────────────────
app.get('/health', async (req, res) => {
  let dbStatus = 'ok';
  let redisStatus = 'ok';

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbStatus = 'error';
  }

  try {
    await redis.ping();
  } catch {
    redisStatus = 'error';
  }

  const status = dbStatus === 'ok' && redisStatus === 'ok' ? 200 : 503;
  res.status(status).json({
    status: status === 200 ? 'healthy' : 'degraded',
    timestamp: new Date().toISOString(),
    services: { database: dbStatus, redis: redisStatus },
  });
});

// ─── Cron Webhooks ──────────────────────────────────────────
app.get('/cron/reminders', async (req, res, next) => {
  try {
    const secret = req.query.secret;
    if (secret !== env.CRON_SECRET) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    
    // Run asynchronously so we don't block the response for UptimeRobot
    processAppointmentReminders().catch((err) => {
      logger.error({ err }, 'Background reminder execution failed');
    });

    res.status(200).json({ status: 'ok', message: 'Reminders triggered in the background' });
  } catch (err) {
    next(err);
  }
});

app.get('/cron/education', async (req, res, next) => {
  try {
    if (req.query.secret !== env.CRON_SECRET) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    dispatchWeeklyEducation().catch((err) => {
      logger.error({ err }, 'Background education dispatch failed');
    });
    res.status(200).json({ status: 'ok', message: 'Education SMS dispatch triggered' });
  } catch (err) {
    next(err);
  }
});

app.get('/cron/retention', async (req, res, next) => {
  try {
    if (req.query.secret !== env.CRON_SECRET) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    processRetentionSms()
      .then((result) => logger.info(result, 'Retention SMS finished'))
      .catch((err) => logger.error({ err }, 'Background retention SMS failed'));
    res.status(200).json({ status: 'ok', message: 'Retention SMS triggered' });
  } catch (err) {
    next(err);
  }
});

// Chat with a doctor: SMS/WhatsApp for unread replies and reminders (also runs every minute below)
app.get('/cron/chat', async (req, res, next) => {
  try {
    if (req.query.secret !== env.CRON_SECRET) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.status(200).json({ status: 'ok', ...(await processChatNotifications()) });
  } catch (err) {
    next(err);
  }
});

// Try the WhatsApp bot before the WhatsApp connection is set up:
// POST /whatsapp/bot/simulate?secret=CRON_SECRET  { "from": "08012345678", "text": "hi" }
app.post('/whatsapp/bot/simulate', async (req, res, next) => {
  try {
    if (req.query.secret !== env.CRON_SECRET) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const from = String(req.body?.from || '');
    if (!from) {
      res.status(400).json({ error: 'from is required' });
      return;
    }
    const reply = await whatsappBot.reply({ from, text: String(req.body?.text ?? '') });
    res.status(200).json({ reply });
  } catch (err) {
    next(err);
  }
});

// ─── Routes ─────────────────────────────────────────────────
app.use('/auth', authRoutes);
app.use('/patients', patientRoutes);
app.use('/patients', symptomTimelineRouter); // GET /patients/:id/symptoms
app.use('/intake', intakeRoutes);
app.use('/risk', riskRoutes);
app.use('/symptoms', symptomRoutes);
app.use('/alerts', alertRoutes);
app.use('/appointments', appointmentRoutes);
app.use('/education', educationRoutes);
app.use('/chats', patientChatRoutes);
app.use('/providers/chats', doctorChatRoutes); // before /providers
app.use('/push', pushRoutes);
app.use('/providers', providerRoutes);
app.use('/admin', adminRoutes);

// ─── Error Handler ──────────────────────────────────────────
app.use(errorHandler);

// ─── Start Server ───────────────────────────────────────────
const PORT = parseInt(env.PORT, 10);

if (env.NODE_ENV !== 'test') {
  initWhatsApp();
  // Chat with a doctor: tell patients who left before reading a reply; remind doctors about unanswered messages
  setInterval(() => {
    processChatNotifications().catch((err) => logger.warn({ err }, 'Chat notifications failed'));
  }, 60 * 1000).unref();
  app.listen(PORT, () => {
    logger.info(`🏥 9Care AI server listening on port ${PORT}`);
  });
}

export default app;
