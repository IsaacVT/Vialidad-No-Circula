// api/subscribe.js
import { savePushSubscription, removePushSubscriptionByEndpoint } from '../lib/push-store.js';

function isValidPushSubscription(sub) {
  if (!sub || typeof sub !== 'object') return false;
  if (typeof sub.endpoint !== 'string' || sub.endpoint.length > 2048) return false;

  try {
    const parsedUrl = new URL(sub.endpoint);
    if (parsedUrl.protocol !== 'https:') return false;
  } catch {
    return false;
  }

  if (!sub.keys || typeof sub.keys !== 'object') return false;
  if (typeof sub.keys.p256dh !== 'string' || sub.keys.p256dh.length < 20 || sub.keys.p256dh.length > 256) {
    return false;
  }
  if (typeof sub.keys.auth !== 'string' || sub.keys.auth.length < 10 || sub.keys.auth.length > 128) {
    return false;
  }
  return true;
}

export default async function handler(req, res) {
  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const sub = body.subscription;
    const includeOrdinary = body.includeOrdinary === true;

    if (!isValidPushSubscription(sub)) {
      return res.status(400).json({ ok: false, error: 'Suscripción Push inválida.' });
    }

    const cleanSubscription = {
      endpoint: sub.endpoint,
      expirationTime: sub.expirationTime ?? null,
      keys: {
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
      },
    };

    await savePushSubscription(cleanSubscription, includeOrdinary);
    return res.status(200).json({ ok: true, includeOrdinary });
  }

  if (req.method === 'DELETE') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    if (typeof body.endpoint === 'string' && body.endpoint.startsWith('https://')) {
      await removePushSubscriptionByEndpoint(body.endpoint);
    }
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ ok: false, error: 'Método no permitido' });
}
