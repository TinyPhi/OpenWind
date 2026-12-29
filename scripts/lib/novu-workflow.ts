/**
 * The Novu workflow that notification e-mail uses (NOTIFICATION_PROVIDER=novu): one e-mail step with the fields that
 * packages/notifications/src/novu-email.ts sends. Those values arrive HTML-escaped.
 */
export interface NovuSettings {
  apiUrl: string;
  apiKey: string;
  workflowId: string;
}

const EMAIL = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,sans-serif;color:#1f2937">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px">
<h2 style="margin:0 0 12px;font-size:20px">{{payload.title}}</h2>
<p style="margin:0 0 24px;font-size:15px;line-height:1.5">{{payload.body}}</p>
{% if payload.link != "" %}<a href="{{payload.link}}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Open in OpenWind</a>{% endif %}
</div></body></html>`;

export function novuSettings(
  env: Readonly<Record<string, string | undefined>>,
): NovuSettings {
  const apiUrl = env["NOVU_API_URL"]?.trim().replace(/\/+$/, "");
  const apiKey = env["NOVU_API_KEY"]?.trim();
  if (!apiUrl || !apiKey) {
    throw new Error("Set NOVU_API_URL and NOVU_API_KEY first.");
  }
  return {
    apiUrl,
    apiKey,
    workflowId: env["NOVU_WORKFLOW_ID"]?.trim() || "openwind-notification",
  };
}

/** Creates the workflow when Novu does not have it. An existing one is left as it is, so a changed template stays. */
export async function ensureNovuWorkflow(
  { apiUrl, apiKey, workflowId }: NovuSettings,
  fetchFn: typeof fetch = fetch,
): Promise<"created" | "exists"> {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetchFn(`${apiUrl}${path}`, {
      redirect: "error",
      method,
      headers: {
        Authorization: `ApiKey ${apiKey}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    }).catch((err: unknown) => {
      // Only the kind of error: its text can repeat the key or the address.
      const kind = err instanceof Error ? err.name : "unknown error";
      throw new Error(`Could not call Novu (${kind}). Check the settings.`);
    });
    return res.status;
  };

  const found = await call(
    "GET",
    `/v2/workflows/${encodeURIComponent(workflowId)}`,
  );
  if (found >= 200 && found < 300) return "exists";
  if (found !== 404) throw new Error(`Novu answered ${found} to the lookup.`);

  const text = { type: "string" };
  const created = await call("POST", "/v2/workflows", {
    name: "OpenWind notification",
    workflowId,
    active: true,
    __source: "editor",
    // Sign-in codes use this workflow, so a person must not be able to switch it off.
    preferences: {
      user: null,
      workflow: {
        all: { enabled: true, readOnly: true },
        channels: { email: { enabled: true } },
      },
    },
    payloadSchema: {
      type: "object",
      properties: { subject: text, title: text, body: text, link: text },
    },
    steps: [
      {
        name: "Email",
        type: "email",
        controlValues: {
          subject: "{{payload.subject}}",
          body: EMAIL,
          editorType: "html",
        },
      },
    ],
  });
  if (created < 200 || created >= 300) {
    throw new Error(`Novu answered ${created} to creating the workflow.`);
  }
  return "created";
}
