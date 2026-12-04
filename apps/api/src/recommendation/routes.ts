import { Router } from 'express';
import { z } from 'zod';
import { optionalAuthenticate, validateQuery } from '../http/middleware';
import { getRecommendations } from './service';

const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(10) });
export const recommendationRouter = Router();
recommendationRouter.get('/recommendations', optionalAuthenticate, validateQuery(querySchema), async (req, res, next) => {
  try { res.json(await getRecommendations(req.user?.role === 'customer' ? req.user.id : undefined, (req.validatedQuery as z.infer<typeof querySchema>).limit)); } catch { next(new Error('Recommendation service failed')); }
});
