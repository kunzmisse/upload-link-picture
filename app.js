const $ = id => document.getElementById(id);
const OK = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp3', 'wav', 'ogg', 'm4a', 'pdf', 'txt'];
const MAX = 10 * 1024 * 1024;
let file = null;

function say(id, text, err) { const e = $(id); e.textContent = text; e.className = 'status' + (err ? ' err' : ''); }

function pick(f) {
  if (!f) return;
  const ext = f.name.split('.').pop().toLowerCase();
  if (!OK.includes(ext)) return say('status', 'Type non accepté. Formats : ' + OK.join(', ') + '.', true);
  if (f.size > MAX) return say('status', 'Fichier trop gros (10 Mo maximum).', true);
  file = f;
  say('status', '');
  $('fname').textContent = f.name + ' (' + (f.size / 1048576).toFixed(2) + ' Mo)';
  $('send').disabled = false;
  $('out').hidden = true;
  const box = $('prev'); box.replaceChildren();
  const url = URL.createObjectURL(f);
  if (f.type.startsWith('image/')) { const i = document.createElement('img'); i.src = url; i.alt = 'Aperçu'; box.appendChild(i); }
  else if (f.type.startsWith('audio/')) { const a = document.createElement('audio'); a.src = url; a.controls = true; box.appendChild(a); }
}

$('file').addEventListener('change', e => pick(e.target.files[0]));
const zone = $('zone');
['dragenter', 'dragover'].forEach(n => zone.addEventListener(n, e => { e.preventDefault(); zone.classList.add('over'); }));
['dragleave', 'drop'].forEach(n => zone.addEventListener(n, e => { e.preventDefault(); zone.classList.remove('over'); }));
zone.addEventListener('drop', e => pick(e.dataTransfer.files[0]));

$('send').addEventListener('click', async () => {
  if (!file) return;
  $('send').disabled = true;
  say('status', 'Envoi en cours…');
  try {
    const r = await fetch('/api/upload', { method: 'POST', headers: { 'x-filename': encodeURIComponent(file.name) }, body: file });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Erreur');
    $('link').value = d.url;
    $('open').href = d.url;
    $('out').hidden = false;
    say('status', 'Envoyé !');
  } catch (e) {
    say('status', e.message, true);
    $('send').disabled = false;
  }
});

$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('link').value); say('status', 'Lien copié.'); }
  catch (e) { $('link').select(); say('status', 'Sélectionné : copie-le à la main.'); }
});

$('rsend').addEventListener('click', async () => {
  const link = $('rlink').value.trim(), reason = $('rreason').value.trim();
  if (!link) return say('rstatus', 'Colle le lien du fichier.', true);
  try {
    const r = await fetch('/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link, reason }) });
    if (!r.ok) throw new Error();
    say('rstatus', 'Merci, le signalement est envoyé.');
  } catch (e) { say('rstatus', 'Impossible d’envoyer le signalement.', true); }
});
