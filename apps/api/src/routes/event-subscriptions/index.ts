import { Hono } from "hono";
import { createFactory } from "hono/factory";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { requireAuth, requireRole, type AuthContext } from "@platform/auth";
import {
  createAdminSubscription,
  listAdminSubscriptions,
  getAdminSubscription,
  updateAdminSubscription,
  approveSubscription,
  disableSubscription,
  enableSubscription,
  rotateSubscriptionSecret,
  deleteSubscription,
  enqueueTestDelivery,
  listSubscriptionDeliveries,
} from "../../services/event-subscriptions/service.js";

type AppVars = { Variables: { auth: AuthContext; requestId: string } };
const factory = createFactory<AppVars>();

const IdParamSchema = z.object({
  id: z.string().uuid(),
});

const CreateSubscriptionSchema = z.object({
  url: z.string().min(1).max(2048),
  eventTypes: z.array(z.string().min(1)).min(1),
  workflowIds: z.array(z.string().uuid()).nullable().optional(),
  contractVersion: z.number().int().min(1).optional(),
  registeredServiceId: z.string().uuid().nullable().optional(),
});

const UpdateSubscriptionSchema = z.object({
  url: z.string().min(1).max(2048).optional(),
  eventTypes: z.array(z.string().min(1)).min(1).optional(),
  workflowIds: z.array(z.string().uuid()).nullable().optional(),
  contractVersion: z.number().int().min(1).optional(),
});

const ApproveSubscriptionSchema = z
  .object({
    expectedUrl: z.string().url().max(2048).optional(),
    expectedUpdatedAt: z.string().datetime().optional(),
  })
  .optional();

const DisableSubscriptionSchema = z
  .object({
    reason: z.string().max(200).optional(),
  })
  .optional();

export const createEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("json", CreateSubscriptionSchema),
  async (c) => {
    const input = c.req.valid("json");
    const { tenantId, userId } = c.get("auth");
    const result = await createAdminSubscription({
      tenantId,
      actorId: userId,
      url: input.url,
      eventTypes: input.eventTypes,
      workflowIds: input.workflowIds ?? null,
      contractVersion: input.contractVersion,
      registeredServiceId: input.registeredServiceId ?? null,
    });
    return c.json(
      { data: { ...result.subscription, secret: result.secret } },
      201,
    );
  },
);

export const listEventSubscriptionsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  async (c) => {
    const { tenantId } = c.get("auth");
    const items = await listAdminSubscriptions(tenantId);
    return c.json({ data: items }, 200);
  },
);

export const getEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId } = c.get("auth");
    const item = await getAdminSubscription(tenantId, id);
    return c.json({ data: item }, 200);
  },
);

export const updateEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  zValidator("json", UpdateSubscriptionSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const { tenantId, userId } = c.get("auth");
    const updated = await updateAdminSubscription({
      tenantId,
      id,
      actorId: userId,
      url: input.url,
      eventTypes: input.eventTypes,
      workflowIds: input.workflowIds,
      contractVersion: input.contractVersion,
    });
    return c.json({ data: updated }, 200);
  },
);

export const deleteEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");
    await deleteSubscription({
      tenantId,
      id,
      actorId: userId,
      actorType: "user",
    });
    return c.body(null, 204);
  },
);

export const approveEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  zValidator("json", ApproveSubscriptionSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const { tenantId, userId } = c.get("auth");
    const updated = await approveSubscription(tenantId, id, userId, {
      expectedUrl: input?.expectedUrl,
      expectedUpdatedAt: input?.expectedUpdatedAt,
    });
    return c.json({ data: updated }, 200);
  },
);

export const disableEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  zValidator("json", DisableSubscriptionSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const { tenantId, userId } = c.get("auth");
    const updated = await disableSubscription(
      tenantId,
      id,
      userId,
      input?.reason,
    );
    return c.json({ data: updated }, 200);
  },
);

export const enableEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");
    const updated = await enableSubscription(tenantId, id, userId);
    return c.json({ data: updated }, 200);
  },
);

export const rotateEventSubscriptionSecretHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");
    const result = await rotateSubscriptionSecret({
      tenantId,
      id,
      actorId: userId,
      actorType: "user",
    });
    return c.json(
      { data: { ...result.subscription, secret: result.secret } },
      200,
    );
  },
);

export const testEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");
    const result = await enqueueTestDelivery(tenantId, id, userId);
    return c.json({ data: result }, 202);
  },
);

export const listEventSubscriptionDeliveriesHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("param", IdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId } = c.get("auth");
    const items = await listSubscriptionDeliveries(tenantId, id);
    return c.json({ data: items }, 200);
  },
);

const router = new Hono<AppVars>();

router.post("/", ...createEventSubscriptionHandler);
router.get("/", ...listEventSubscriptionsHandler);
router.get("/:id", ...getEventSubscriptionHandler);
router.patch("/:id", ...updateEventSubscriptionHandler);
router.delete("/:id", ...deleteEventSubscriptionHandler);
router.post("/:id/approve", ...approveEventSubscriptionHandler);
router.post("/:id/disable", ...disableEventSubscriptionHandler);
router.post("/:id/enable", ...enableEventSubscriptionHandler);
router.post("/:id/rotate-secret", ...rotateEventSubscriptionSecretHandler);
router.post("/:id/test", ...testEventSubscriptionHandler);
router.get("/:id/deliveries", ...listEventSubscriptionDeliveriesHandler);

export { router as eventSubscriptionsRouter };
