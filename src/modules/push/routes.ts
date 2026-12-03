import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth';
import { rbac } from '../../middleware/rbac';
import { validate } from '../../middleware/validate';
import { AuthRequest } from '../../utils/types';
import { PushOwner, removeSubscription, saveSubscription, vapidKeys } from '../../services/push';

export const subscriptionSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
const endpointSchema = z.object({ endpoint: z.string().url().max(1000) });

const ownerOf = (req: AuthRequest): PushOwner =>
  req.user!.role === 'patient' ? { patient_id: req.user!.id } : { doctor_id: req.user!.id };

/** Mounted at /push */
export const pushRoutes = Router();

/** GET /push/public-key: the key browsers need to subscribe (public by design) */
pushRoutes.get('/public-key', async (_req, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ publicKey: (await vapidKeys()).publicKey });
  } catch (err) {
    next(err);
  }
});

/** POST /push/subscription: this browser gets notifications for the signed-in patient or doctor */
pushRoutes.post(
  '/subscription',
  authenticate,
  rbac('patient', 'doctor', 'department_head'),
  validate(subscriptionSchema),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      await saveSubscription(ownerOf(req), req.body, req.headers['user-agent']);
      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

/** DELETE /push/subscription: stop notifications to this browser (sign-out or "turn off") */
pushRoutes.delete(
  '/subscription',
  authenticate,
  rbac('patient', 'doctor', 'department_head'),
  validate(endpointSchema),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      await removeSubscription(ownerOf(req), req.body.endpoint);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);
