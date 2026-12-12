const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { Readable } = require('stream');

/* Réglages : ils viennent des variables d'environnement de Render, jamais du code */
const PORT = process.env.PORT || 3000;
const SB = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const KEY = process.env.SUPABASE_SERVICE_KEY || '';
const BUCKET = process.env.BUCKET || 'fichiers';
const ADMIN = process.env.ADMIN_KEY || '';

const MAX = 10 * 1024 * 1024;            // 10 Mo par fichier
const LIFE = 30 * 24 * 3600 * 1000;      // les liens expirent après 30 jours
const PUB = path.join(__dirname, 'public');

/* Seuls ces types sont acceptés. Pas de HTML, de SVG ni de programmes. */
const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8'
};
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

const hits = new Map();
function limited(ip, max) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 3600000);
  list.push(now); hits.set(ip, list);
  return list.length > max;
}
const ipOf = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { req.destroy(); return reject(new Error('Fichier trop gros (10 Mo maximum).')); }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => reject(new Error('Envoi interrompu.')));
  });
}

async function upload(req, res) {
  if (!SB || !KEY) return send(res, 500, { error: 'Le serveur n’est pas encore configuré.' });
  if (limited(ipOf(req), 20)) return send(res, 429, { error: 'Trop d’envois, réessaie plus tard.' });
  let name = '';
  try { name = decodeURIComponent(req.headers['x-filename'] || ''); } catch (e) {}
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (!TYPES[ext]) return send(res, 400, { error: 'Type de fichier non autorisé.' });
  if ((+req.headers['content-length'] || 0) > MAX) return send(res, 413, { error: 'Fichier trop gros (10 Mo maximum).' });
  try {
    const buf = await readBody(req, MAX);
    if (!buf.length) return send(res, 400, { error: 'Fichier vide.' });
    const id = Date.now() + '-' + crypto.randomBytes(8).toString('hex') + '.' + ext;
    const r = await fetch(`${SB}/storage/v1/object/${BUCKET}/${id}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + KEY, apikey: KEY, 'Content-Type': TYPES[ext] },
      body: buf
    });
    if (!r.ok) { console.log('Erreur stockage', r.status); return send(res, 502, { error: 'Le stockage a refusé le fichier.' }); }
    const proto = req.headers['x-forwarded-proto'] || 'http';
    send(res, 200, { id, url: `${proto}://${req.headers.host}/f/${id}` });
  } catch (e) { send(res, 400, { error: e.message }); }
}

async function download(req, res, id) {
  const m = /^(\d{13})-[a-f0-9]{16}\.([a-z0-9]+)$/.exec(id);
  if (!m || !TYPES[m[2]]) { res.writeHead(404); return res.end('Fichier introuvable'); }
  if (Date.now() - Number(m[1]) > LIFE) { res.writeHead(410); return res.end('Ce lien a expiré'); }
  try {
    const h = { Authorization: 'Bearer ' + KEY, apikey: KEY };
    if (req.headers.range) h.Range = req.headers.range;
    const r = await fetch(`${SB}/storage/v1/object/${BUCKET}/${id}`, { headers: h });
    if (!r.ok) { res.writeHead(404); return res.end('Fichier introuvable'); }
    const out = {
      'Content-Type': TYPES[m[2]], 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600'
    };
    ['content-length', 'content-range'].forEach(k => { if (r.headers.get(k)) out[k] = r.headers.get(k); });
    res.writeHead(r.status, out);
    Readable.fromWeb(r.body).pipe(res);
  } catch (e) { res.writeHead(502); res.end('Erreur'); }
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/api/upload' && req.method === 'POST') return upload(req, res);
  if (u.pathname.startsWith('/f/')) return download(req, res, u.pathname.slice(3));

  if (u.pathname === '/api/report' && req.method === 'POST') {
    if (limited(ipOf(req), 10)) return send(res, 429, { error: 'Trop de signalements.' });
    try {
      const d = JSON.parse((await readBody(req, 5000)).toString() || '{}');
      console.log('SIGNALEMENT', String(d.link || '').slice(0, 300), '|', String(d.reason || '').slice(0, 500));
      return send(res, 200, { ok: true });
    } catch (e) { return send(res, 400, { error: 'Signalement invalide.' }); }
  }

  if (u.pathname === '/api/admin/delete' && req.method === 'DELETE') {
    if (!ADMIN || req.headers['x-admin-key'] !== ADMIN) return send(res, 403, { error: 'Refusé.' });
    const id = u.searchParams.get('id') || '';
    if (!/^\d{13}-[a-f0-9]{16}\.[a-z0-9]+$/.test(id)) return send(res, 400, { error: 'Identifiant invalide.' });
    const r = await fetch(`${SB}/storage/v1/object/${BUCKET}/${id}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + KEY, apikey: KEY } });
    return send(res, r.ok ? 200 : 502, { ok: r.ok });
  }

  const file = path.normalize(path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Page introuvable'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, () => console.log('Serveur prêt sur le port ' + PORT));
