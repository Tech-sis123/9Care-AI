import { describe, it, expect, vi } from 'vitest';
import { validateLenient } from '../src/middleware/validateLenient';
import { doctorPregnancyUpdateSchema } from '../src/modules/providers/schemas';

function run(body: unknown) {
  const req: any = { body };
  const res: any = { locals: {}, status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  validateLenient(doctorPregnancyUpdateSchema)(req, res, next);
  return { req, res, next };
}

describe('validateLenient (doctor pregnancy save)', () => {
  it('passes a normal booking through untouched', () => {
    const { req, res, next } = run({
      booking_weight: 68,
      booking_bp_systolic: 110,
      booking_bp_diastolic: 70,
      pcv: 32,
    });
    expect(next).toHaveBeenCalled();
    expect(req.body.booking_weight).toBe(68);
    expect(req.body.pcv).toBe(32);
    expect(res.locals.droppedFields).toEqual([]);
  });

  it('drops one bad value but keeps the rest of the save', () => {
    const { req, res, next } = run({
      booking_weight: 0, // invalid: must be > 0
      booking_bp_systolic: 110.5, // invalid: must be a whole number
      booking_bp_diastolic: 70,
      pcv: 32,
    });
    expect(next).toHaveBeenCalled();
    expect(req.body.booking_weight).toBeUndefined();
    expect(req.body.booking_bp_systolic).toBeUndefined();
    expect(req.body.booking_bp_diastolic).toBe(70);
    expect(req.body.pcv).toBe(32);
    expect(res.locals.droppedFields.map((d: any) => d.path).sort()).toEqual([
      'booking_bp_systolic',
      'booking_weight',
    ]);
  });

  it('drops one bad vitals entry value without losing the other vitals', () => {
    const { req, next } = run({
      vitals_log: [{ date: '2026-12-01', bp_systolic: '120', weight_kg: { bad: true } }],
    });
    expect(next).toHaveBeenCalled();
    expect(req.body.vitals_log[0].bp_systolic).toBe('120');
    expect(req.body.vitals_log[0].weight_kg).toBeUndefined();
  });

  it('does not change the request object it was given', () => {
    const original = { booking_weight: 0, pcv: 32 };
    run(original);
    expect(original.booking_weight).toBe(0);
  });

  it('still rejects a body that is not an object', () => {
    const { res, next } = run('not a form');
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
