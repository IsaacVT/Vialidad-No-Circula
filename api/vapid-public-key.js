// api/vapid-public-key.js
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  const publicKey = process.env.VAPID_PUBLIC_KEY || '';
  if (!publicKey) {
    return res.status(503).json({ ok: false, error: 'VAPID_PUBLIC_KEY no configurada en Vercel.' });
  }
  return res.status(200).json({ ok: true, publicKey });
}
