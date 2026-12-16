// api/came.js
// Función Serverless en Vercel: consulta anónima de activación y suspensión de contingencias CAMe

const CAME_BASE = 'https://www.gob.mx';
const CAME_INDEX_URL = 'https://www.gob.mx/comisionambiental';
const AIRE_CDMX_URL = 'http://www.aire.cdmx.gob.mx/default.php';

const FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-MX,es;q=0.9',
};

const ORDINARY_ENGOMADO_BY_DOW = {
  1: [5, 6], // Lunes: Amarillo
  2: [7, 8], // Martes: Rosa
  3: [3, 4], // Miércoles: Rojo
  4: [1, 2], // Jueves: Verde
  5: [9, 0], // Viernes: Azul
};

const ENGOMADO_DIGITS = {
  amarillo: [5, 6],
  rosa: [7, 8],
  rojo: [3, 4],
  verde: [1, 2],
  azul: [9, 0],
};

const MONTHS_ES = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};

function getCdmxDateInfo(offsetDays = 0) {
  const target = new Date(Date.now() + offsetDays * 86400000);
  const iso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(target);

  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
  return { iso, year: y, month: m, day: d, dow };
}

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
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLatestBulletinUrls(html) {
  // Captura rutas relativas y absolutas (/prensa/, /articulos/, /es/articulos/) en orden de aparición
  const regex =
    /href=["']((?:https?:\/\/www\.gob\.mx)?\/comisionambiental\/(?:prensa|articulos|es\/articulos)\/[^"'#?]+)["']/gi;
  const urls = new Set();
  let match;
  while ((match = regex.exec(html)) !== null && urls.size < 6) {
    const rawHref = match[1];
    const fullUrl = rawHref.startsWith('http') ? rawHref : `${CAME_BASE}${rawHref}`;
    urls.add(fullUrl);
  }
  return Array.from(urls);
}

function extractTargetDateIso(plainText, cdmxToday, cdmxTomorrow) {
  const relativeDateRegex =
    /(hoy|ma[ñn]ana)\s+(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\s+(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)/i;
  const relMatch = plainText.match(relativeDateRegex);
  if (relMatch) {
    const day = Number(relMatch[2]);
    const month = MONTHS_ES[relMatch[3].toLowerCase()];
    let year = cdmxToday.year;
    if (month === 1 && cdmxToday.month === 12) year += 1;
    if (month === 12 && cdmxToday.month === 1) year -= 1;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const weekdayDateRegex =
    /(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\s+(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)/i;
  const wdMatch = plainText.match(weekdayDateRegex);
  if (wdMatch) {
    const day = Number(wdMatch[1]);
    const month = MONTHS_ES[wdMatch[2].toLowerCase()];
    let year = cdmxToday.year;
    if (month === 1 && cdmxToday.month === 12) year += 1;
    if (month === 12 && cdmxToday.month === 1) year -= 1;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const fullDateRegex =
    /(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s+de\s+(20\d{2})/i;
  const fullMatch = plainText.match(fullDateRegex);
  if (fullMatch) {
    const day = Number(fullMatch[1]);
    const month = MONTHS_ES[fullMatch[2].toLowerCase()];
    const year = Number(fullMatch[3]);
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  if (/ma[ñn]ana[\s\S]{0,60}?deber[aá]n\s+suspender\s+su\s+circulaci[oó]n/i.test(plainText)) {
    return cdmxTomorrow.iso;
  }

  return cdmxToday.iso;
}

function extractHourTag(plainText, url) {
  const hourMatch = plainText.match(/\b(\d{1,2})[:.](\d{2})(?:\s*(?:horas|hrs))?\b/i);
  if (hourMatch) {
    return `${hourMatch[1].padStart(2, '0')}-${hourMatch[2]}`;
  }
  const slugMatch = String(url || '').match(/(\d{2}-\d{2}-hrs)/i);
  return slugMatch ? slugMatch[1] : 'oficial';
}

function getFallbackDigitsByIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
  return ORDINARY_ENGOMADO_BY_DOW[dow] || [];
}

function buildFallbackHologram1(digits00) {
  if (!digits00 || digits00.length === 0) return [];
  const isOddEngomado = digits00[0] % 2 !== 0;
  const parityDigits = isOddEngomado ? [1, 3, 5, 7, 9] : [0, 2, 4, 6, 8];
  return [...new Set([...parityDigits, ...digits00])].sort((a, b) => a - b);
}

function extractRestricted00Digits(plainText, targetDateIso) {
  const blockMatch = plainText.match(
    /holograma\s+de\s+verificaci[oó]n\s+0\s+y\s+00([\s\S]{0,180}?)(?:\.|\n|4\.)/i
  );

  if (blockMatch && blockMatch[1]) {
    const segment = blockMatch[1];
    const platePart = segment.match(/terminaci[oó]n\s+de\s+placa\s+([0-9,\syouó]+)/i);
    if (platePart && platePart[1]) {
      const digits = platePart[1].match(/\d/g);
      if (digits && digits.length >= 2) {
        return [...new Set(digits.map(Number))];
      }
    }

    const colorMatch = segment.match(/engomado\s+(amarillo|rosa|rojo|verde|azul)/i);
    if (colorMatch) {
      return ENGOMADO_DIGITS[colorMatch[1].toLowerCase()] || [];
    }
  }

  return getFallbackDigitsByIso(targetDateIso);
}

function extractRestricted1Digits(plainText, fallback00) {
  const blockMatch = plainText.match(
    /holograma\s+de\s+verificaci[oó]n\s+1([\s\S]{0,180}?)(?:\.|\n|3\.)/i
  );
  if (blockMatch && blockMatch[1]) {
    const platePart = blockMatch[1].match(/terminaci[oó]n\s+de\s+placa\s+([0-9,\syouó]+)/i);
    if (platePart && platePart[1]) {
      const digits = platePart[1].match(/\d/g);
      if (digits && digits.length >= 4) {
        return [...new Set(digits.map(Number))].sort((a, b) => a - b);
      }
    }
  }
  return buildFallbackHologram1(fallback00);
}

function isSuspensionBulletin(lowerText) {
  return /(?:se\s+suspende[n]?|concluye[n]?|finaliza[n]?|se\s+levanta[n]?)\s+(?:la\s+|las\s+)?(?:medidas\s+de\s+)?(?:fase\s*(?:i|1|ii|2)\s+de\s+)?contingencia\s+ambiental/i.test(
    lowerText
  );
}

function evaluateBulletinText(plainText, url, cdmxToday, cdmxTomorrow) {
  const lower = plainText.toLowerCase();
  const targetDateIso = extractTargetDateIso(plainText, cdmxToday, cdmxTomorrow);
  const hourTag = extractHourTag(plainText, url);

  if (isSuspensionBulletin(lower)) {
    return {
      activa: false,
      suspendida: true,
      suspensionId: `${targetDateIso}_suspendida_${hourTag}`,
      targetDateIso,
      isContinuation: false,
      fase: 'Suspendida',
      hologramas0y00: [],
      holograma1: [],
    };
  }

  const hasContingencySignal =
    /(?:se\s+activa|se\s+mantiene|contin[uú]a)\s+(?:la\s+)?(?:fase\s*(?:i|1|ii|2)\s+de\s+)?contingencia\s+ambiental/i.test(
      lower
    ) ||
    (/deber[aá]n\s+suspender\s+su\s+circulaci[oó]n/i.test(lower) &&
      /holograma\s+de\s+verificaci[oó]n\s+0\s+y\s+00/i.test(lower));

  if (!hasContingencySignal) {
    return null;
  }

  const isFase2 = /fase\s*(?:ii|2)/i.test(lower);
  const isContinuation = /(?:se\s+mantiene|contin[uú]a)/i.test(lower);
  const digits00 = extractRestricted00Digits(plainText, targetDateIso);
  const digits1 = extractRestricted1Digits(plainText, digits00);

  return {
    activa: true,
    suspendida: false,
    suspensionId: null,
    targetDateIso,
    isContinuation,
    fase: isFase2 ? 'Fase II' : 'Fase I (Doble Hoy No Circula)',
    hologramas0y00: digits00,
    holograma1: digits1,
  };
}

function checkTopIndexCardSuspension(indexHtml, cdmxToday, cdmxTomorrow) {
  // Analiza los primeros 2500 caracteres de texto visible en la portada de CAMe (tarjeta más reciente)
  const topSnippet = stripHtml(indexHtml).slice(0, 2500);
  const suspensionMatch = topSnippet.match(
    /(?:se\s+suspende[n]?|concluye[n]?|finaliza[n]?|se\s+levanta[n]?)[\s\S]{0,180}?contingencia\s+ambiental[\s\S]{0,140}?(\d{1,2}\s+de\s+[a-záéíóú]+\s+de\s+20\d{2})/i
  );
  if (!suspensionMatch) return null;

  return evaluateBulletinText(suspensionMatch[0], CAME_INDEX_URL, cdmxToday, cdmxTomorrow);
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
  res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=30');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  const cdmxToday = getCdmxDateInfo(0);
  const cdmxTomorrow = getCdmxDateInfo(1);
  const restriccionesPorFecha = {};
  let latestSourceUrl = CAME_INDEX_URL;

  try {
    const indexHtml = await fetchText(CAME_INDEX_URL);

    // 1. Verificación inmediata en la tarjeta superior de la portada de CAMe
    const topCardSuspension = checkTopIndexCardSuspension(indexHtml, cdmxToday, cdmxTomorrow);
    if (topCardSuspension && topCardSuspension.suspendida) {
      restriccionesPorFecha[topCardSuspension.targetDateIso] = topCardSuspension;
    }

    // 2. Revisión de los boletines individuales en orden cronológico (más reciente primero)
    const bulletinUrls = extractLatestBulletinUrls(indexHtml);
    for (const url of bulletinUrls) {
      const bulletinHtml = await fetchText(url);
      if (!bulletinHtml) continue;

      const parsed = evaluateBulletinText(stripHtml(bulletinHtml), url, cdmxToday, cdmxTomorrow);
      if (!parsed) continue;

      if (!restriccionesPorFecha[parsed.targetDateIso]) {
        restriccionesPorFecha[parsed.targetDateIso] = parsed;
      }
      if (latestSourceUrl === CAME_INDEX_URL) {
        latestSourceUrl = url;
      }

      // Si el boletín más reciente confirma suspensión hoy, no sobrescribir con boletines previos
      if (parsed.suspendida && parsed.targetDateIso === cdmxToday.iso) {
        restriccionesPorFecha[cdmxToday.iso] = parsed;
        latestSourceUrl = url;
        break;
      }
    }

    // 3. Si hoy se suspendió la contingencia, anular cualquier restricción preventiva de mañana
    if (restriccionesPorFecha[cdmxToday.iso]?.suspendida) {
      delete restriccionesPorFecha[cdmxTomorrow.iso];
    }

    // 4. Si solo apareció el boletín de mañana con "Continúa / Se mantiene Fase I" y hoy no hubo suspensión
    const tomorrowEntry = restriccionesPorFecha[cdmxTomorrow.iso];
    if (
      tomorrowEntry &&
      tomorrowEntry.activa &&
      tomorrowEntry.isContinuation &&
      !restriccionesPorFecha[cdmxToday.iso]
    ) {
      const todayDigits00 = getFallbackDigitsByIso(cdmxToday.iso);
      restriccionesPorFecha[cdmxToday.iso] = {
        activa: true,
        suspendida: false,
        suspensionId: null,
        targetDateIso: cdmxToday.iso,
        isContinuation: true,
        fase: tomorrowEntry.fase,
        hologramas0y00: todayDigits00,
        holograma1: buildFallbackHologram1(todayDigits00),
      };
    }

    // 5. Respaldo secundario si no se encontraron boletines individuales
    if (Object.keys(restriccionesPorFecha).length === 0) {
      const secondaryHtml = `${indexHtml} ${await fetchText(AIRE_CDMX_URL)}`;
      const secondaryParsed = evaluateBulletinText(
        stripHtml(secondaryHtml),
        CAME_INDEX_URL,
        cdmxToday,
        cdmxTomorrow
      );
      if (secondaryParsed) {
        restriccionesPorFecha[secondaryParsed.targetDateIso] = secondaryParsed;
      }
    }

    const hoyRule = restriccionesPorFecha[cdmxToday.iso] || { activa: false, suspendida: false };
    const mananaRule = restriccionesPorFecha[cdmxTomorrow.iso] || { activa: false, suspendida: false };
    const anyActive = Boolean(hoyRule.activa || mananaRule.activa);
    const suspendidaHoy = Boolean(hoyRule.suspendida && !hoyRule.activa);

    let fase = 'Normal';
    let mensaje =
      'Operación ordinaria del programa Hoy No Circula en CDMX y 18 municipios del Edomex.';

    if (hoyRule.activa) {
      fase = hoyRule.fase;
      mensaje = `Contingencia Ambiental ${hoyRule.fase} activa hoy. Restricción para hologramas 0 y 00 con terminación ${hoyRule.hologramas0y00.join(' y ')}.`;
    } else if (mananaRule.activa) {
      fase = mananaRule.fase;
      mensaje = `Contingencia Ambiental ${mananaRule.fase} activa para mañana. Hologramas 0 y 00 terminación ${mananaRule.hologramas0y00.join(' y ')}.`;
    } else if (suspendidaHoy) {
      fase = 'Suspendida';
      mensaje =
        'Contingencia Ambiental suspendida por la CAMe. Se reanuda la operación ordinaria del programa Hoy No Circula.';
    }

    return res.status(200).json({
      ok: true,
      contingenciaActiva: anyActive,
      suspendidaHoy,
      suspensionId: suspendidaHoy ? hoyRule.suspensionId : null,
      fase,
      hoyIso: cdmxToday.iso,
      mananaIso: cdmxTomorrow.iso,
      restriccionesPorFecha,
      restriccionesExtra: {
        hologramas0y00: hoyRule.activa ? hoyRule.hologramas0y00 : [],
        holograma1: hoyRule.activa ? hoyRule.holograma1 : [],
      },
      mensaje,
      fuenteUrl: latestSourceUrl,
      verificadoEn: new Date().toISOString(),
    });
  } catch {
    return res.status(200).json({
      ok: false,
      contingenciaActiva: false,
      suspendidaHoy: false,
      suspensionId: null,
      fase: 'Normal',
      hoyIso: cdmxToday.iso,
      mananaIso: cdmxTomorrow.iso,
      restriccionesPorFecha: {},
      restriccionesExtra: { hologramas0y00: [], holograma1: [] },
      mensaje:
        'Operación ordinaria del programa Hoy No Circula en CDMX y 18 municipios del Edomex.',
      fuenteUrl: CAME_INDEX_URL,
      verificadoEn: new Date().toISOString(),
    });
  }
}
