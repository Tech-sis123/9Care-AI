import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth';
import { rbac } from '../../middleware/rbac';
import { validate } from '../../middleware/validate';
import { chatController } from './controller';

export const messageSchema = z.object({
  body: z.string({ error: 'Type a message' }).trim().min(1, 'Type a message').max(4000, 'Please keep the message under 4000 characters'),
});

/** Patient side, mounted at /chats */
export const patientChatRoutes = Router();
patientChatRoutes.use(authenticate, rbac('patient'));
patientChatRoutes.get('/', chatController.listMine);
patientChatRoutes.get('/unread', chatController.unreadCount);
patientChatRoutes.post('/', validate(messageSchema), chatController.start);
patientChatRoutes.get('/:id', chatController.getMine);
patientChatRoutes.post('/:id/messages', validate(messageSchema), chatController.sendMine);

/** Doctor side, mounted at /providers/chats */
export const doctorChatRoutes = Router();
doctorChatRoutes.use(authenticate, rbac('doctor', 'department_head'));
doctorChatRoutes.get('/', chatController.listForDoctor);
doctorChatRoutes.get('/:id', chatController.getForDoctor);
doctorChatRoutes.post('/:id/messages', validate(messageSchema), chatController.replyAsDoctor);
doctorChatRoutes.post('/:id/close', chatController.closeAsDoctor);
