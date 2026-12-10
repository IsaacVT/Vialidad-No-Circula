// api/cron-push.js
import crypto from 'node:crypto';
import webpush from 'web-push';
import { fetchOfficialCameStatus } from '../lib/came-service.js';
import {
  getAllPushSubscriptions,
  removePushSubscriptionByEndpoint,
  getLastBroadcastEventId,
  setLastBroadcastEventId,
} from '../lib/push-store.js';

function isAuthorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;

  const authHeader = req.headers.authorization || '';
  const expected = `Bearer ${secret}`;
  if (authHeader.length !== expected.length) return false;

  return crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected));
}

export default async function handler(req, res) {
  if (!isAuthorized(req)) {
    return res.status(401).json({ ok: false, error: 'No autorizado' });
  }

  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:soporte@hoynocircula.local';

  if (!publicKey || !privateKey) {
    return res.status(503).json({ ok: false, error: 'Faltan llaves VAPID en variables de entorno.' });
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);

  const forceTest = req.query?.force === '1';
  const status = await fetchOfficialCameStatus();
  const lastEventId = await getLastBroadcastEventId();

  // Solo transmite cuando hay una contingencia activa o una suspensión reciente distinta al último aviso
  if (!forceTest && (status.eventId === 'normal' || status.eventId === lastEventId)) {
    return res.status(200).json({
      ok: true,
      sent: 0,
      skipped: true,
      reason: status.eventId === 'normal' ? 'Operación ordinaria' : 'Evento ya notificado previamente',
      eventId: status.eventId,
    });
  }

  const subscriptions = await getAllPushSubscriptions();
  const pushPayload = JSON.stringify({
    type: 'CAME_UPDATE',
    eventId: forceTest ? `test_${Date.now()}` : status.eventId,
    contingenciaActiva: status.contingenciaActiva,
    suspendidaHoy: status.suspendidaHoy,
    fase: status.fase,
    hoyIso: status.hoyIso,
    mananaIso: status.mananaIso,
    restriccionesPorFecha: status.restriccionesPorFecha,
    mensaje: status.mensaje,
  });

  let sent = 0;
  let removed = 0;

  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, pushPayload, { TTL: 3600 });
        sent += 1;
      } catch (err) {
        // Si el usuario revocó permisos o desinstaló la app (404 / 410), limpiamos su endpoint anónimo
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          await removePushSubscriptionByEndpoint(sub.endpoint);
          removed += 1;
        }
      }
    })
  );

  if (!forceTest && status.eventId !== 'normal') {
    await setLastBroadcastEventId(status.eventId);
  }

  return res.status(200).json({
    ok: true,
    eventId: status.eventId,
    totalSubscribers: subscriptions.length,
    sent,
    removed,
  });
}
