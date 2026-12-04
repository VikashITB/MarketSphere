import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../http/errors';
import { authenticate, requireActiveSeller, requireRole, sellerProductOwnership, sellerSkuOwnership, validate, validateParams, validateQuery } from '../http/middleware';
import { adjustInventory, createProduct, createSku, getPublicProduct, getSellerProduct, listPublicProducts, listSellerProducts, updateProduct, updateSku } from './service';

const idParams = z.object({ productId: z.string().uuid() });
const skuParams = z.object({ skuId: z.string().uuid() });
const productInput = z.object({
  name: z.string().trim().min(1).max(200), slug: z.string().trim().min(1).max(160).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().max(5000).optional(), category: z.string().trim().min(1).max(100), status: z.enum(['draft', 'active', 'archived']).optional()
});
const productPatch = productInput.partial().refine((value) => Object.keys(value).length > 0, 'At least one product field is required');
const skuInput = z.object({
  skuCode: z.string().trim().min(1).max(100), price: z.coerce.number().positive(), currency: z.string().trim().length(3).regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).optional(),
  attributes: z.record(z.unknown()).optional(), stockOnHand: z.coerce.number().int().min(0).optional()
});
const skuPatch = skuInput.omit({ stockOnHand: true }).partial().refine((value) => Object.keys(value).length > 0, 'At least one SKU field is required');
const inventoryInput = z.object({
  quantityDelta: z.coerce.number().int().refine((value) => value !== 0, 'quantityDelta cannot be zero'),
  movementType: z.enum(['purchase', 'sale', 'return', 'adjustment', 'reservation_release']).default('adjustment'),
  referenceId: z.string().uuid().optional()
});
const publicQuery = z.object({ search: z.string().trim().max(100).optional(), category: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(50).default(20) });

const seller = Router();
seller.use(authenticate, requireRole('seller'), requireActiveSeller);

seller.get('/products', async (req, res, next) => {
  try { res.json({ products: await listSellerProducts(req.sellerId!) }); } catch (error) { next(error); }
});
seller.post('/products', validate(productInput), async (req, res, next) => {
  try { res.status(201).json({ product: await createProduct(req.sellerId!, req.body) }); } catch (error) { next(error); }
});
seller.get('/products/:productId', validateParams(idParams), sellerProductOwnership, async (req, res, next) => {
  try { res.json({ product: await getSellerProduct(req.sellerId!, req.params.productId as string) }); } catch (error) { next(error); }
});
seller.patch('/products/:productId', validateParams(idParams), sellerProductOwnership, validate(productPatch), async (req, res, next) => {
  try { res.json({ product: await updateProduct(req.sellerId!, req.params.productId as string, req.body) }); } catch (error) { next(error); }
});
seller.post('/products/:productId/skus', validateParams(idParams), sellerProductOwnership, validate(skuInput), async (req, res, next) => {
  try { res.status(201).json({ sku: await createSku(req.sellerId!, req.params.productId as string, req.body) }); } catch (error) { next(error); }
});
seller.patch('/skus/:skuId', validateParams(skuParams), sellerSkuOwnership, validate(skuPatch), async (req, res, next) => {
  try { res.json({ sku: await updateSku(req.sellerId!, req.params.skuId as string, req.body) }); } catch (error) { next(error); }
});
seller.post('/skus/:skuId/inventory-adjustments', validateParams(skuParams), sellerSkuOwnership, validate(inventoryInput), async (req, res, next) => {
  try {
    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 200) throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required');
    res.json({ inventory: await adjustInventory(req.sellerId!, req.params.skuId as string, { ...req.body, idempotencyKey }, req.user!.id) });
  } catch (error) { next(error); }
});

export const catalogRouter = Router();
catalogRouter.get('/products', validateQuery(publicQuery), async (req, res, next) => {
  try { res.json(await listPublicProducts(req.validatedQuery as z.infer<typeof publicQuery>)); } catch (error) { next(error); }
});
catalogRouter.get('/products/:productId', validateParams(idParams), async (req, res, next) => {
  try { res.json({ product: await getPublicProduct(req.params.productId as string) }); } catch (error) { next(error); }
});
catalogRouter.use('/seller', seller);
