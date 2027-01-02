import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  requireAuth,
  requireActingPerson,
  type AuthContext,
  type ActingPersonContext,
} from "@platform/auth";
import { createFactory } from "hono/factory";
import { requireTicketScope } from "./require-ticket-scope.js";
import {
  upsertServiceSubscription,
  getServiceSubscription,
  deleteSubscription,
  rotateSubscriptionSecret,
} from "../../services/event-subscriptions/service.js";

type Variables = {
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
};

const factory = createFactory<Variables>();

const UpsertServiceSubscriptionSchema = z.object({
  url: z.string().min(1).max(2048),
  eventTypes: z.array(z.string().min(1)).min(1),
  contractVersion: z.number().int().min(1).optional(),
});

function requireServiceKey(actingPerson: ActingPersonContext): string | null {
  if (
    actingPerson.isService !== true ||
    !actingPerson.userId.startsWith("service:")
  ) {
    return null;
  }
  const id = actingPerson.userId.slice("service:".length);
  return id.length > 0 ? id : null;
}

export const upsertServiceEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireActingPerson(),
  requireTicketScope("read"),
  zValidator("json", UpsertServiceSubscriptionSchema),
  async (c) => {
    const actingPerson = c.get("actingPerson");
    const serviceId = requireServiceKey(actingPerson);
    if (!serviceId) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: "Only service keys may register an event subscription",
        },
        403,
      );
    }

    const { tenantId } = c.get("auth");
    const input = c.req.valid("json");
    const result = await upsertServiceSubscription({
      tenantId,
      serviceId,
      url: input.url,
      eventTypes: input.eventTypes,
      contractVersion: input.contractVersion,
    });

    if (result.created) {
      return c.json(
        { data: { ...result.subscription, secret: result.secret } },
        201,
      );
    }
    return c.json({ data: result.subscription }, 200);
  },
);

export const getServiceEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireActingPerson(),
  requireTicketScope("read"),
  async (c) => {
    const actingPerson = c.get("actingPerson");
    const serviceId = requireServiceKey(actingPerson);
    if (!serviceId) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: "Only service keys may read a service event subscription",
        },
        403,
      );
    }
    const { tenantId } = c.get("auth");
    const sub = await getServiceSubscription(tenantId, serviceId);
    return c.json({ data: sub }, 200);
  },
);

export const deleteServiceEventSubscriptionHandler = factory.createHandlers(
  requireAuth(),
  requireActingPerson(),
  requireTicketScope("read"),
  async (c) => {
    const actingPerson = c.get("actingPerson");
    const serviceId = requireServiceKey(actingPerson);
    if (!serviceId) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: "Only service keys may delete a service event subscription",
        },
        403,
      );
    }
    const { tenantId } = c.get("auth");
    const sub = await getServiceSubscription(tenantId, serviceId);
    await deleteSubscription({
      tenantId,
      id: sub.id,
      actorId: `service:${serviceId}`,
      actorType: "service",
    });
    return c.body(null, 204);
  },
);

export const rotateServiceEventSubscriptionSecretHandler =
  factory.createHandlers(
    requireAuth(),
    requireActingPerson(),
    requireTicketScope("read"),
    async (c) => {
      const actingPerson = c.get("actingPerson");
      const serviceId = requireServiceKey(actingPerson);
      if (!serviceId) {
        return c.json(
          {
            error: "FORBIDDEN",
            message:
              "Only service keys may rotate a service event subscription secret",
          },
          403,
        );
      }
      const { tenantId } = c.get("auth");
      const sub = await getServiceSubscription(tenantId, serviceId);
      const result = await rotateSubscriptionSecret({
        tenantId,
        id: sub.id,
        actorId: `service:${serviceId}`,
        actorType: "service",
      });
      return c.json(
        { data: { ...result.subscription, secret: result.secret } },
        200,
      );
    },
  );
