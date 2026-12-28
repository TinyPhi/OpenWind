import type { MiddlewareHandler } from "hono";
import {
  httpRequestsTotal,
  httpRequestDuration,
  securityAuthFailuresTotal,
} from "@platform/telemetry";

interface TelemetryEnv {
  Variables: {
    auth?: {
      tenantId: string;
    };
  };
}

function classifyAuthSurface(
  path: string,
): "third_party" | "platform_admin" | "api" {
  if (path === "/api/v1" || path.startsWith("/api/v1/")) {
    return "third_party";
  }
  if (path === "/platform-admin" || path.startsWith("/platform-admin/")) {
    return "platform_admin";
  }
  return "api";
}

export function telemetry(): MiddlewareHandler<TelemetryEnv> {
  return async (c, next) => {
    const path = c.req.path;
    // Skip metrics and health check paths to avoid telemetry noise
    if (
      path === "/metrics" ||
      path === "/health" ||
      path === "/ready" ||
      path === "/healthz"
    ) {
      return await next();
    }

    const start = performance.now();
    await next();
    const duration = (performance.now() - start) / 1000;

    const route = c.req.routePath;
    const method = c.req.method;
    const status = String(c.res.status);
    const tenantId = c.get("auth")?.tenantId ?? "unauthenticated";

    const labels = {
      method,
      route,
      status,
      tenant_id: tenantId,
    };

    httpRequestsTotal.add(1, labels);
    httpRequestDuration.record(duration, labels);

    if (c.res.status === 401 || c.res.status === 403) {
      securityAuthFailuresTotal.add(1, {
        surface: classifyAuthSurface(path),
        reason: c.res.status === 401 ? "unauthorized" : "forbidden",
      });
    }
  };
}
