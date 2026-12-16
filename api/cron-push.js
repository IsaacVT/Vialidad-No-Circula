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

function sanitizeEnvValue(val) {
  return String(val || '').trim().replace(/^["']|["']$/g, '');
}

function normalizeVapidSubject(rawSubject) {
  const cleaned = sanitizeEnvValue(rawSubject);
  if (!cleaned) return 'mailto:soporte@hoynocircula.local';
  if (cleaned.startsWith('mailto:') || cleaned.startsWith('https://')) return cleaned;
  if (cleaned.includes('@')) return `mailto:${cleaned}`;
  return 'mailto:soporte@hoynocircula.local';
}

function isAuthorized(req) {
  const secret = sanitizeEnvValue(process.env.CRON_SECRET);
  if (!secret) return true;

  const authHeader = String(req.headers?.authorization || '').trim();
  const expected = `Bearer ${secret}`;
  if (authHeader.length !== expected.length) return false;

  return crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected));
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  try {
    if (!isAuthorized(req)) {
      return res.status(401).json({ ok: false, error: 'No autorizado' });
    }

    const publicKey = sanitizeEnvValue(process.env.VAPID_PUBLIC_KEY);
    const privateKey = sanitizeEnvValue(process.env.VAPID_PRIVATE_KEY);
    const subject = normalizeVapidSubject(process.env.VAPID_SUBJECT);

    if (!publicKey || !privateKey) {
      return res.status(503).json({
        ok: false,
        error: 'Faltan VAPID_PUBLIC_KEY o VAPID_PRIVATE_KEY en las variables de entorno de Vercel.',
      });
    }

    try {
      webpush.setVapidDetails(subject, publicKey, privateKey);
    } catch {
      return res.status(500).json({
        ok: false,
        error: 'Formato inválido en VAPID_PUBLIC_KEY o VAPID_PRIVATE_KEY.',
      });
    }

    const parsedUrl = new URL(req.url || '/api/cron-push', 'https://localhost');
    const forceTest = parsedUrl.searchParams.get('force') === '1';

    const status = await fetchOfficialCameStatus();
    const lastEventId = await getLastBroadcastEventId();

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
      isTest: forceTest,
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
      isTest: forceTest,
      eventId: status.eventId,
      totalSubscribers: subscriptions.length,
      sent,
      removed,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: 'Error interno al procesar el envío push.',
      code: err?.code || 'INTERNAL_ERROR',
    });
  }
}
