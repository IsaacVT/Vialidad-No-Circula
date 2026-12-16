// sw.js
// Service Worker: evaluación privada de restricciones en segundo plano (sin compartir datos)

const DB_NAME = 'hnc_sw_db';
const DB_VERSION = 1;
const STORE_NAME = 'vehicle_store';

const ORDINARY_BY_DOW = {
  1: [5, 6],
  2: [7, 8],
  3: [3, 4],
  4: [1, 2],
  5: [9, 0],
};

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readIdb(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeIdb(key, value) {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {}
}

function getDowFromIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

function getDayOfMonthFromIso(iso) {
  return Number(iso.split('-')[2]);
}

function extractLastDigit(plate) {
  const clean = String(plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digits = clean.match(/\d/g);
  return digits ? Number(digits[digits.length - 1]) : null;
}

function evaluateVehicleForDate(isoDate, lastDigit, hologram, rule) {
  const dow = getDowFromIso(isoDate);
  const hol = String(hologram || '').toLowerCase();
  const ordinaryDigits = ORDINARY_BY_DOW[dow] || [];

  if (hol === 'exento') {
    return { canCirculate: true, reason: 'Vehículo exento de restricciones.' };
  }

  if (rule && rule.activa) {
    if (['0', '00', '0/00'].includes(hol)) {
      const restricted00 =
        Array.isArray(rule.hologramas0y00) && rule.hologramas0y00.length > 0
          ? rule.hologramas0y00.map(Number)
          : ordinaryDigits;
      const blocked = restricted00.includes(lastDigit);
      return {
        canCirculate: !blocked,
        reason: blocked
          ? `Contingencia ${rule.fase}: suspenden circulación holograma 0/00 terminación ${restricted00.join(' u ')}.`
          : '',
      };
    }
    if (hol === '2') {
      return {
        canCirculate: false,
        reason: `Contingencia ${rule.fase}: holograma 2 suspende circulación de 5:00 a 22:00 h.`,
      };
    }
    if (hol === '1') {
      const restricted1 =
        Array.isArray(rule.holograma1) && rule.holograma1.length > 0
          ? rule.holograma1.map(Number)
          : ordinaryDigits;
      const blocked = restricted1.includes(lastDigit) || dow === 6;
      return {
        canCirculate: !blocked,
        reason: blocked
          ? `Contingencia ${rule.fase}: suspenden circulación holograma 1 terminación ${restricted1.join(', ')}.`
          : '',
      };
    }
  }

  // Reglas ordinarias (entre semana y sabatino)
  if (['0', '00', '0/00'].includes(hol) || dow === 0) {
    return { canCirculate: true, reason: '' };
  }

  if (dow === 6) {
    if (hol === '2') {
      return {
        canCirculate: false,
        reason: 'Programa Hoy No Circula Sabatino: holograma 2 descansa todos los sábados de 5:00 a 22:00 h.',
      };
    }
    if (hol === '1') {
      const weekOfMonth = Math.ceil(getDayOfMonthFromIso(isoDate) / 7);
      const isOdd = lastDigit % 2 !== 0;
      const rests =
        (isOdd && (weekOfMonth === 1 || weekOfMonth === 3)) ||
        (!isOdd && (weekOfMonth === 2 || weekOfMonth === 4));
      return {
        canCirculate: !rests,
        reason: rests
          ? `Hoy No Circula Sabatino (${weekOfMonth}° sábado del mes): descansa holograma 1 terminación ${isOdd ? 'impar' : 'par'} de 5:00 a 22:00 h.`
          : '',
      };
    }
  }

  const ordinaryRest = ordinaryDigits.includes(lastDigit);
  return {
    canCirculate: !ordinaryRest,
    reason: ordinaryRest
      ? `Programa Hoy No Circula ordinario: tu holograma ${hologram} con terminación ${lastDigit} descansa de 5:00 a 22:00 h.`
      : '',
  };
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      if (!event.data) return;

      let payload;
      try {
        payload = event.data.json();
      } catch {
        return;
      }

      const vehicle = await readIdb('vehicle');
      if (!vehicle || !vehicle.plate) return;

      // 1. Modo de prueba forzada (?force=1)
      if (payload.isTest) {
        await self.registration.showNotification(
          `🔔 [PRUEBA] Alertas activas (${vehicle.plate})`,
          {
            body: `Conexión push verificada con la app cerrada. Placa ${vehicle.plate} (Hol. ${vehicle.hologram}) • Recordatorio ordinario: ${vehicle.notifyOrdinary ? 'Activado' : 'Desactivado'}.`,
            tag: `test_${Date.now()}`,
            renotify: true,
          }
        );
        return;
      }

      const lastDigit = extractLastDigit(vehicle.plate);
      if (lastDigit === null) return;

      const byDate = payload.restriccionesPorFecha || {};
      const todayRule = byDate[payload.hoyIso] || null;
      const tomorrowRule = byDate[payload.mananaIso] || null;

      // 2. Pulso diario de verificación ordinaria (si el usuario activó el interruptor)
      if (payload.type === 'ORDINARY_CHECK') {
        if (!vehicle.notifyOrdinary) return;

        const targetIso = payload.slot === 'pm' ? payload.mananaIso : payload.hoyIso;
        const targetLabel = payload.slot === 'pm' ? 'MAÑANA' : 'HOY';
        const targetRule = byDate[targetIso] || null;

        const dedupKey = `ordinary_${targetIso}_${vehicle.plate}_${vehicle.hologram}`;
        const lastNotified = await readIdb('lastPushKey');
        if (lastNotified === dedupKey) return;

        const evalResult = evaluateVehicleForDate(
          targetIso,
          lastDigit,
          vehicle.hologram,
          targetRule
        );

        if (!evalResult.canCirculate) {
          await writeIdb('lastPushKey', dedupKey);
          await self.registration.showNotification(
            `📅 ${targetLabel} NO CIRCULAS (${vehicle.plate})`,
            {
              body: evalResult.reason,
              tag: dedupKey,
              renotify: true,
            }
          );
        }
        return;
      }

      // 3. Eventos extraordinarios de la CAMe (Activación o Suspensión)
      const dedupKey = `${payload.eventId}_${vehicle.plate}_${vehicle.hologram}`;
      const lastNotified = await readIdb('lastPushKey');
      if (lastNotified === dedupKey) return;

      const isSuspended = Boolean(payload.suspendidaHoy || todayRule?.suspendida);
      let notificationTitle = '';
      let notificationBody = '';

      if (isSuspended) {
        const ordinaryStatus = evaluateVehicleForDate(
          payload.hoyIso,
          lastDigit,
          vehicle.hologram,
          { activa: false, suspendida: true }
        );
        await writeIdb('lastPushKey', dedupKey);
        notificationTitle = ordinaryStatus.canCirculate
          ? `✅ Contingencia suspendida: YA CIRCULAS (${vehicle.plate})`
          : `ℹ️ Contingencia suspendida (${vehicle.plate})`;
        notificationBody = ordinaryStatus.canCirculate
          ? 'La CAMe levantó la contingencia ambiental. Se reanuda la circulación ordinaria y tu vehículo sí circula.'
          : 'La CAMe levantó la contingencia, pero hoy aplica tu descanso semanal ordinario.';
      } else {
        const checks = [
          { iso: payload.hoyIso, label: 'HOY', rule: todayRule },
          { iso: payload.mananaIso, label: 'MAÑANA', rule: tomorrowRule },
        ];

        for (const item of checks) {
          if (!item.rule || !item.rule.activa) continue;
          const res = evaluateVehicleForDate(item.iso, lastDigit, vehicle.hologram, item.rule);
          if (!res.canCirculate) {
            await writeIdb('lastPushKey', dedupKey);
            notificationTitle = `⚠️ ${item.label} NO CIRCULAS (${vehicle.plate})`;
            notificationBody = res.reason;
            break;
          }
        }
      }

      if (notificationTitle) {
        await self.registration.showNotification(notificationTitle, {
          body: notificationBody,
          tag: dedupKey,
          renotify: true,
        });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('/');
    })
  );
});
