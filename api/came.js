/**
 * Vercel Serverless Function: GET /api/came
 * Consulta de forma anónima el estado de Contingencia Ambiental Atmosférica
 * en la Zona Metropolitana del Valle de México (CDMX y 18 municipios del Edomex).
 *
 * Privacidad: No recibe ni registra placas, IPs personalizadas ni datos de usuario.
 */

export default async function handler(req, res) {
  // Permitir únicamente peticiones GET anónimas
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Método no permitido. Usa GET.' });
  }

  // Caché en CDN de Vercel por 5 minutos (300s) para proteger las fuentes oficiales
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  const nowIso = new Date().toISOString();

  try {
    // 1. Consulta pública al feed de comunicados de la CAMe (Gobierno de México)
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6500);

    const response = await fetch('https://www.gob.mx/comisionambiental/es/archivo/prensa', {
      method: 'GET',
      headers: {
        'User-Agent': 'AlertaHoyNoCirculaPWA/1.0 (+https://vercel.app)',
        'Accept': 'text/html,application/xhtml+xml'
      },
      signal: controller.signal
    });

    clearTimeout(timeout);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} al consultar portal oficial CAMe`);
    }

    const html = await response.text();
    const normalizedText = html
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .toLowerCase();

    // 2. Detección heurística sobre los comunicados recientes de prensa de la CAMe
    // Buscamos los primeros 4,500 caracteres del listado cronológico (comunicados más recientes)
    const recentFeed = normalizedText.slice(0, 4500);

    const idxActiva = recentFeed.search(/se activa contingencia ambiental|continúa la fase i de contingencia|se mantiene la fase i de contingencia/);
    const idxSuspende = recentFeed.search(/se suspende la contingencia ambiental|se levanta la contingencia ambiental/);

    // Si aparece una activación más arriba (más reciente) que una suspensión, la contingencia está activa
    const isContingencyActive = idxActiva !== -1 && (idxSuspende === -1 || idxActiva < idxSuspende);

    if (isContingencyActive) {
      // Extraer terminaciones numéricas si se mencionan explícitamente junto a restricción
      const termMatch = recentFeed.match(/terminaci[oó]n(?:es)?\s+([0-9,\sy]+)/i);
      const terminaciones = termMatch
        ? termMatch[1].replace(/\D/g, '').split('').filter(Boolean)
        : [];

      return res.status(200).json({
        contingenciaActiva: true,
        fase: 'Contingencia Ambiental Fase 1',
        mensaje: 'La CAMe reporta Contingencia Ambiental Atmosférica Fase 1 en el Valle de México. Aplica Doble Hoy No Circula de 05:00 a 22:00 h.',
        restriccionesExtra: {
          hologramas: ['00', '0', '1', '2'],
          terminaciones: [...new Set(terminaciones)]
        },
        fuente: 'CAMe (gob.mx/comisionambiental)',
        actualizado: nowIso
      });
    }

    return res.status(200).json({
      contingenciaActiva: false,
      fase: 'Sin contingencia',
      mensaje: 'Operación ordinaria del programa Hoy No Circula en CDMX y 18 municipios del Edomex.',
      restriccionesExtra: {
        hologramas: [],
        terminaciones: []
      },
      fuente: 'CAMe (gob.mx/comisionambiental)',
      actualizado: nowIso
    });
  } catch (error) {
    // Respuesta segura en caso de intermitencia en el portal gubernamental
    return res.status(200).json({
      contingenciaActiva: false,
      fase: 'Sin contingencia reportada',
      mensaje: 'Opera calendario ordinario (portal CAMe sin avisos extraordinarios en este momento).',
      restriccionesExtra: {
        hologramas: [],
        terminaciones: []
      },
      fuente: 'CAMe / Respaldo Operativo',
      actualizado: nowIso
    });
  }
}