import { env } from "@platform/config";
import { logger } from "@platform/logger";

const SEND_CONCURRENCY = 5;

export interface NovuEmail {
  notificationId: string;
  title: string;
  body: string;
  /** Absolute, or null for an e-mail without a button. */
  link: string | null;
  recipients: ReadonlyArray<{ userId: string; email: string | null }>;
}

/** The Novu template puts these values into HTML as they are. Braces too: Novu's templates are Liquid. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;");
}

/** Plain text, so no HTML escapes: one line, with nothing that opens a Liquid tag. */
function subjectLine(title: string): string {
  return title.replace(/[\r\n]+/g, " ").replace(/\{(?=[{%])/g, "{ ");
}

/** Null when Novu took the e-mail, otherwise a reason that holds none of Novu's answer: that can repeat the address. */
async function trigger(
  mail: NovuEmail,
  userId: string,
  email: string,
): Promise<string | null> {
  try {
    const res = await fetch(
      `${env.NOVU_API_URL?.replace(/\/+$/, "")}/v1/events/trigger`,
      {
        method: "POST",
        headers: {
          Authorization: `ApiKey ${env.NOVU_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: env.NOVU_WORKFLOW_ID,
          to: { subscriberId: userId, email },
          // The same on a retry, so Novu can drop a second copy.
          transactionId: `${mail.notificationId}:${userId}`,
          payload: {
            subject: subjectLine(mail.title),
            title: escapeHtml(mail.title),
            body: escapeHtml(mail.body),
            link: escapeHtml(mail.link ?? ""),
          },
        }),
        // A redirect would send the address and the text, which can hold a sign-in code, to another host.
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    const text = await res.text();
    if (!res.ok) {
      // Novu drops a duplicate after it has answered "processed"; this is for a version that refuses it here.
      const alreadySent =
        res.status === 400 && /transactionId.*not unique/i.test(text);
      return alreadySent ? null : `http ${res.status}`;
    }
    // Novu answers 2xx for a switched-off workflow too: only "processed" means that it will send.
    const status = /"status"\s*:\s*"([a-z_]+)"/.exec(text)?.[1];
    return status === "processed" ? null : `status ${status ?? "unknown"}`;
  } catch (err) {
    return err instanceof Error ? err.name : "unknown error";
  }
}

/**
 * Sends one e-mail per recipient through Novu (NOTIFICATION_PROVIDER=novu) and returns how many Novu took. Recipients
 * without an address are left out. Throws when Novu did not take one of them; it is safe to call again with the same
 * notificationId.
 */
export async function sendNovuEmail(mail: NovuEmail): Promise<number> {
  const targets = mail.recipients.flatMap(({ userId, email }) =>
    email ? [{ userId, email }] : [],
  );
  const failures: string[] = [];
  for (let i = 0; i < targets.length; i += SEND_CONCURRENCY) {
    const results = await Promise.all(
      targets
        .slice(i, i + SEND_CONCURRENCY)
        .map(({ userId, email }) => trigger(mail, userId, email)),
    );
    failures.push(...results.filter((r) => r !== null));
  }
  if (failures.length > 0) {
    throw new Error(
      `Novu did not take ${failures.length} of ${targets.length} e-mails (${[...new Set(failures)].join(", ")})`,
    );
  }
  if (targets.length === 0) {
    logger.warn(
      { notificationId: mail.notificationId },
      "novu-email: no recipient has an address; nothing sent",
    );
    return 0;
  }
  logger.info(
    {
      notificationId: mail.notificationId,
      sent: targets.length,
      withoutAddress: mail.recipients.length - targets.length,
    },
    "novu-email: handed over",
  );
  return targets.length;
}
