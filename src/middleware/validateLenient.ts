import { Request, Response, NextFunction } from 'express';
import { ZodSchema } from 'zod';

export type DroppedField = { path: string; message: string };

const MAX_PASSES = 10;

/** Remove the value at `path` from `obj`, in place. Returns false if there was nothing to remove. */
function removeAt(obj: unknown, path: PropertyKey[]): boolean {
  if (!path.length || obj == null || typeof obj !== 'object') return false;
  let parent: any = obj;
  for (let i = 0; i < path.length - 1; i += 1) {
    parent = parent?.[path[i] as any];
    if (parent == null || typeof parent !== 'object') return false;
  }
  const key = path[path.length - 1] as any;
  if (!(key in parent)) return false;
  if (Array.isArray(parent)) parent[key] = null;
  else delete parent[key];
  return true;
}

/**
 * Like `validate`, but a bad value does not throw away the whole request.
 *
 * Each field that fails validation is removed and the rest is checked again, so one
 * typo (a weight of 0, a BP of 110.5) no longer blocks every other value on the form.
 * The removed fields are put on `res.locals.droppedFields` so the handler can tell the
 * user exactly what was not saved. The request is only rejected (400) when the body
 * as a whole is unusable.
 */
export const validateLenient = (schema: ZodSchema) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const body: unknown =
      req.body && typeof req.body === 'object' ? structuredClone(req.body) : req.body;
    const dropped: DroppedField[] = [];

    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const result = schema.safeParse(body);
      if (result.success) {
        req.body = result.data;
        res.locals.droppedFields = dropped;
        next();
        return;
      }

      let removedAny = false;
      for (const issue of result.error.issues) {
        const path = issue.path as PropertyKey[];
        // Try the exact field first, then fall back to its top-level field.
        if (removeAt(body, path) || (path.length > 1 && removeAt(body, path.slice(0, 1)))) {
          dropped.push({ path: path.map(String).join('.'), message: issue.message });
          removedAny = true;
        }
      }
      if (!removedAny) break;
    }

    const final = schema.safeParse(body);
    res.status(400).json({
      error: 'validation_failed',
      issues: final.success
        ? []
        : final.error.issues.map((e) => ({ path: e.path.map(String).join('.'), message: e.message })),
    });
  };
};
