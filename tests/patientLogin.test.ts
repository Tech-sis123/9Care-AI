import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcrypt';

vi.mock('../src/config/redis', async () => {
  const { default: RedisMock } = await import('ioredis-mock');
  return { redis: new RedisMock() };
});

vi.mock('../src/config/prisma', () => ({
  default: { patient: { findFirst: vi.fn(), findUnique: vi.fn() } },
}));

import prisma from '../src/config/prisma';
import { authController } from '../src/modules/auth/controller';

const patient = (hash: string) => ({
  id: 'p-ada',
  name: 'Ada Okafor',
  phone_number: '+2348031234567',
  email: 'ada@example.com',
  username: null,
  password_hash: hash,
  intake_status: 'submitted',
});

const login = async (body: Record<string, string>) => {
  const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
  const next = vi.fn();
  await authController.patientLogin({ body } as any, res, next);
  return { res, next };
};

describe('patient log-in', () => {
  let hash: string;
  beforeEach(async () => {
    vi.mocked(prisma.patient.findFirst).mockReset();
    vi.mocked(prisma.patient.findUnique).mockReset();
    hash ||= await bcrypt.hash('secret12', 4);
  });

  it('logs in with the phone number she signed up with, however she types it', async () => {
    vi.mocked(prisma.patient.findFirst).mockResolvedValue(patient(hash) as any);
    const { res, next } = await login({ phone: '0803 123 4567', password: 'secret12' });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].access_token).toBeTruthy();
    const where = vi.mocked(prisma.patient.findFirst).mock.calls[0][0]!.where as any;
    expect(where.phone_number.in).toEqual(expect.arrayContaining(['+2348031234567', '08031234567']));
    expect(prisma.patient.findUnique).not.toHaveBeenCalled();
  });

  it('a wrong password or an unknown phone gets the same "invalid" answer', async () => {
    vi.mocked(prisma.patient.findFirst).mockResolvedValueOnce(patient(hash) as any).mockResolvedValueOnce(null);
    for (const password of ['wrong-one', 'secret12']) {
      const { next } = await login({ phone: '08031234567', password });
      expect(next.mock.calls[0][0].statusCode).toBe(401);
    }
  });

  it('email and username log-ins work as before', async () => {
    vi.mocked(prisma.patient.findUnique).mockResolvedValue(patient(hash) as any);
    await login({ identifier: 'ada@example.com', password: 'secret12' });
    await login({ identifier: 'ada.okafor', password: 'secret12' });
    expect(vi.mocked(prisma.patient.findUnique).mock.calls.map((c) => c[0]!.where)).toEqual([
      { email: 'ada@example.com' },
      { username: 'ada.okafor' },
    ]);
    expect(prisma.patient.findFirst).not.toHaveBeenCalled();
  });
});
