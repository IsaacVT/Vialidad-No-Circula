// api/cron-push.js
import crypto from 'node:crypto';
import webpush from 'web-push';
import { fetchOfficialCameStatus } from '../lib/came-service.js';
import {
  getAllPushRecords,
  removePushSubscriptionByEndpoint,
  getLastBroadcastEventId,
  setLastBroadcastEventId,
  getLastDailySlotId,
  setLastDailySlotId,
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

function getCdmxHour() {
  const hourStr = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    hour12: false,
  }).format(new Date());
  return Number(hourStr);
}

function resolveDailyOrdinarySlot(hoyIso) {
  const hour = getCdmxHour();
  // Ventana matutina (6:00 a 8:59 AM CDMX): alerta descanso de HOY
  if (hour >= 6 && hour <= 8) {
    return { slot: 'am', slotId: `ordinary_am_${hoyIso}` };
  }
  // Ventana nocturna (8:00 a 10:59 PM CDMX): alerta descanso de MAÑANA
  if (hour >= 20 && hour <= 22) {
    return { slot: 'pm', slotId: `ordinary_pm_${hoyIso}` };
  }
  return null;
}

async function broadcastToRecords(records, payloadString) {
  let sent = 0;
  let removed = 0;

  await Promise.allSettled(
    records.map(async (record) => {
      try {
        await webpush.sendNotification(record.subscription, payloadString, { TTL: 3600 });
        sent += 1;
      } catch (err) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          await removePushSubscriptionByEndpoint(record.subscription.endpoint);
          removed += 1;
        }
      }
    })
  );

  return { sent, removed };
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
    const forceOrdinary = parsedUrl.searchParams.get('ordinary') === '1';

    const status = await fetchOfficialCameStatus();
    const records = await getAllPushRecords();

    // 1. Modo de prueba forzada (?force=1)
    if (forceTest) {
      const testPayload = JSON.stringify({
        type: 'CAME_UPDATE',
        isTest: true,
        eventId: `test_${Date.now()}`,
        hoyIso: status.hoyIso,
        mananaIso: status.mananaIso,
        restriccionesPorFecha: status.restriccionesPorFecha,
      });
      const result = await broadcastToRecords(records, testPayload);
      return res.status(200).json({
        ok: true,
        mode: 'force_test',
        totalSubscribers: records.length,
        ...result,
      });
    }

    // 2. Prioridad 1: Cambio de estado extraordinario en la CAMe (Activación o Suspensión)
    const lastEventId = await getLastBroadcastEventId();
    if (status.eventId !== 'normal' && status.eventId !== lastEventId) {
      const camePayload = JSON.stringify({
        type: 'CAME_UPDATE',
        isTest: false,
        eventId: status.eventId,
        contingenciaActiva: status.contingenciaActiva,
        suspendidaHoy: status.suspendidaHoy,
        fase: status.fase,
        hoyIso: status.hoyIso,
        mananaIso: status.mananaIso,
        restriccionesPorFecha: status.restriccionesPorFecha,
        mensaje: status.mensaje,
      });

      const result = await broadcastToRecords(records, camePayload);
      await setLastBroadcastEventId(status.eventId);

      return res.status(200).json({
        ok: true,
        mode: 'came_event',
        eventId: status.eventId,
        totalSubscribers: records.length,
        ...result,
      });
    }

    // 3. Prioridad 2: Pulso diario para descansos ordinarios (solo suscriptores con includeOrdinary)
    const dailyWindow = forceOrdinary
      ? { slot: 'am', slotId: `ordinary_test_${Date.now()}` }
      : resolveDailyOrdinarySlot(status.hoyIso);
    const lastDailySlotId = await getLastDailySlotId();

    if (dailyWindow && (forceOrdinary || dailyWindow.slotId !== lastDailySlotId)) {
      const ordinarySubscribers = records.filter((r) => r.includeOrdinary);
      if (ordinarySubscribers.length > 0) {
        const ordinaryPayload = JSON.stringify({
          type: 'ORDINARY_CHECK',
          slot: dailyWindow.slot,
          slotId: dailyWindow.slotId,
          hoyIso: status.hoyIso,
          mananaIso: status.mananaIso,
          restriccionesPorFecha: status.restriccionesPorFecha,
        });

        const result = await broadcastToRecords(ordinarySubscribers, ordinaryPayload);
        if (!forceOrdinary) {
          await setLastDailySlotId(dailyWindow.slotId);
        }

        return res.status(200).json({
          ok: true,
          mode: 'ordinary_daily',
          slot: dailyWindow.slot,
          slotId: dailyWindow.slotId,
          ordinarySubscribers: ordinarySubscribers.length,
          ...result,
        });
      }

      if (!forceOrdinary) {
        await setLastDailySlotId(dailyWindow.slotId);
      }
    }

    return res.status(200).json({
      ok: true,
      sent: 0,
      skipped: true,
      reason: 'Sin cambios en CAMe ni ventana ordinaria pendiente',
      eventId: status.eventId,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: 'Error interno al procesar el envío push.',
      code: err?.code || 'INTERNAL_ERROR',
    });
  }
}
