// api/came.js
// Función Serverless en Vercel: consulta anónima de comunicados CAMe (sin datos del usuario)

const CAME_BASE = 'https://www.gob.mx';
const CAME_INDEX_URL = 'https://www.gob.mx/comisionambiental';
const AIRE_CDMX_URL = 'http://www.aire.cdmx.gob.mx/default.php';

const FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-MX,es;q=0.9',
};

const ORDINARY_ENGOMADO_BY_DAY = {
  1: [5, 6], // Lunes: Amarillo
  2: [7, 8], // Martes: Rosa
  3: [3, 4], // Miércoles: Rojo
  4: [1, 2], // Jueves: Verde
  5: [9, 0], // Viernes: Azul
};

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&iacute;/gi, 'í')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&uacute;/gi, 'ú')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLatestBulletinUrls(html) {
  const regex = /href=["'](\/comisionambiental\/(?:prensa|es\/articulos)\/[^"'#?]+)["']/gi;
  const urls = new Set();
  let match;
  while ((match = regex.exec(html)) !== null && urls.size < 3) {
    urls.add(`${CAME_BASE}${match[1]}`);
  }
  return Array.from(urls);
}

function extractRestricted00Digits(plainText) {
  // Busca el bloque oficial: "holograma de verificación 0 y 00 ... terminación de placa 7 u 8"
  const blockMatch = plainText.match(
    /holograma\s+de\s+verificaci[oó]n\s+0\s+y\s+00[\s\S]{0,140}?terminaci[oó]n\s+de\s+placa\s+([0-9,\syuo]+)/i
  );
  if (blockMatch && blockMatch[1]) {
    const digits = blockMatch[1].match(/\d/g);
    if (digits && digits.length > 0) {
      return [...new Set(digits.map(Number))];
    }
  }
  // Respaldo: engomado del día en CDMX (hora local)
  const cdmxDate = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' })
  );
  return ORDINARY_ENGOMADO_BY_DAY[cdmxDate.getDay()] || [];
}

function evaluateBulletinText(plainText) {
  const lower = plainText.toLowerCase();

  // Si el comunicado más reciente anuncia explícitamente el levantamiento
  const isLifted =
    /(?:se\s+suspende|concluye|finaliza)\s+la\s+contingencia\s+ambiental/i.test(lower) &&
    !/deber[aá]n\s+suspender\s+su\s+circulaci[oó]n/i.test(lower);

  if (isLifted) {
    return { contingenciaActiva: false };
  }

  const hasContingencySignal =
    /(?:se\s+activa|se\s+mantiene|contin[uú]a)\s+(?:la\s+)?(?:fase\s*(?:i|1|ii|2)\s+de\s+)?contingencia\s+ambiental/i.test(
      lower
    ) ||
    (/deber[aá]n\s+suspender\s+su\s+circulaci[oó]n/i.test(lower) &&
      /holograma\s+de\s+verificaci[oó]n\s+0\s+y\s+00/i.test(lower));

  if (!hasContingencySignal) {
    return { contingenciaActiva: false };
  }

  const isFase2 = /fase\s*(?:ii|2)/i.test(lower);
  const digits00 = extractRestricted00Digits(plainText);

  return {
    contingenciaActiva: true,
    fase: isFase2 ? 'Fase II' : 'Fase I (Doble Hoy No Circula)',
    restriccionesExtra: {
      hologramas0y00: digits00,
    },
  };
}

async function fetchText(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, { headers: FETCH_HEADERS, signal: controller.signal });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timeout);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=60');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  try {
    const indexHtml = await fetchText(CAME_INDEX_URL);
    const bulletinUrls = extractLatestBulletinUrls(indexHtml);

    // Revisamos primero el boletín más reciente, luego la portada y finalmente Aire CDMX
    const candidateSources = [...bulletinUrls];
    for (const url of candidateSources) {
      const bulletinHtml = await fetchText(url);
      if (!bulletinHtml) continue;
      const evaluated = evaluateBulletinText(stripHtml(bulletinHtml));
      if (evaluated.contingenciaActiva) {
        return res.status(200).json({
          ok: true,
          contingenciaActiva: true,
          fase: evaluated.fase,
          mensaje: `Contingencia Ambiental ${evaluated.fase} activa. Restricción para hologramas 0 y 00 con terminación ${evaluated.restriccionesExtra.hologramas0y00.join(' y ')}.`,
          restriccionesExtra: evaluated.restriccionesExtra,
          fuenteUrl: url,
          verificadoEn: new Date().toISOString(),
        });
      }
      // Si el boletín más reciente ya fue validado y no hay contingencia, detenemos la búsqueda
      if (bulletinHtml.length > 500) {
        break;
      }
    }

    // Revisión secundaria en portada de CAMe y portal Aire CDMX
    const secondaryHtml = `${indexHtml} ${await fetchText(AIRE_CDMX_URL)}`;
    const secondaryEval = evaluateBulletinText(stripHtml(secondaryHtml));

    if (secondaryEval.contingenciaActiva) {
      return res.status(200).json({
        ok: true,
        contingenciaActiva: true,
        fase: secondaryEval.fase,
        mensaje: `Contingencia Ambiental ${secondaryEval.fase} activa en el Valle de México.`,
        restriccionesExtra: secondaryEval.restriccionesExtra,
        fuenteUrl: CAME_INDEX_URL,
        verificadoEn: new Date().toISOString(),
      });
    }

    return res.status(200).json({
      ok: true,
      contingenciaActiva: false,
      fase: 'Normal',
      mensaje: 'Operación ordinaria del programa Hoy No Circula en CDMX y 18 municipios del Edomex.',
      restriccionesExtra: { hologramas0y00: [] },
      fuenteUrl: CAME_INDEX_URL,
      verificadoEn: new Date().toISOString(),
    });
  } catch {
    return res.status(200).json({
      ok: false,
      contingenciaActiva: false,
      fase: 'Normal',
      mensaje: 'Operación ordinaria del programa Hoy No Circula en CDMX y 18 municipios del Edomex.',
      restriccionesExtra: { hologramas0y00: [] },
      verificadoEn: new Date().toISOString(),
    });
  }
}
