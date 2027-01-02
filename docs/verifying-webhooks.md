# Verifying OpenWind webhooks

For developers who receive webhooks from OpenWind: event subscriptions and connector deliveries.

OpenWind signs every delivery as [Standard Webhooks](https://www.standardwebhooks.com/) defines, so you can check it with a published library. Always verify before you act on a request: your URL is public, and anyone can send to it.

## What you receive

| Header              | Value                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------- |
| `webhook-id`        | The delivery's ID. It stays the same when OpenWind retries the delivery.               |
| `webhook-timestamp` | When this attempt was sent, in seconds since 1970 (UTC).                               |
| `webhook-signature` | One or more signatures, separated by spaces. Each is `v1,` followed by a base64 value. |

Your signing secret starts with `whsec_`. OpenWind shows it once, when you create the subscription or rotate the secret, so store it like a password.

## With a library

Libraries exist for many languages; see the [Standard Webhooks repository](https://github.com/standard-webhooks/standard-webhooks/tree/main/libraries). In Node.js, with `npm install standardwebhooks express`:

```js
import express from "express";
import { Webhook } from "standardwebhooks";

const webhook = new Webhook(process.env.OPENWIND_WEBHOOK_SECRET); // whsec_...
const app = express();

app.post("/openwind", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try {
    event = webhook.verify(req.body, req.headers);
  } catch {
    return res.status(401).end();
  }
  // Skip event.deliveryId if you have handled it before, then queue the work.
  res.status(204).end();
});

app.listen(3000);
```

**Verify the raw body**, exactly as it arrived. Parsing the JSON and writing it out again can change it, and the signature then fails.

## Without a library

1. Read the three headers. Refuse the request if one is missing.
2. Refuse it if `webhook-timestamp` is more than 5 minutes from your clock. This stops old requests from being replayed.
3. Remove `whsec_` from your secret and base64-decode the rest. The result is the key.
4. Join the ID, the timestamp and the raw body with full stops: `{webhook-id}.{webhook-timestamp}.{body}`.
5. Calculate the HMAC-SHA256 of that text with the key, and base64-encode it.
6. Split `webhook-signature` on spaces. Accept the request if any `v1,` value equals yours, using a constant-time comparison.

## Handling deliveries

- **Answer with a 2xx status within 15 seconds.** Anything else, including a redirect, counts as a failure and is retried. Do slow work after you answer.
- **Expect repeats.** Keep the `webhook-id` values you have handled and skip them.
- **Expect events out of order.** For event subscriptions, apply an event only if its `data.sequence` is higher than the last one you applied for that work item.

## Changing the secret

After you rotate an event subscription's secret, each delivery carries two signatures for 24 hours, one for the new secret and one for the old. Switch to the new secret in that time and no delivery fails.
