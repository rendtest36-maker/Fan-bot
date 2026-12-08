import makeWASocket, { useMultiFileAuthState, DisconnectReason, downloadMediaMessage, Browsers } from 'baileys';
import pino from 'pino';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const DATA = process.env.DATA_DIR || './data';
const MEDIA = path.join(DATA, 'media');
fs.mkdirSync(MEDIA, { recursive: true });

const digits = s => (s || '').replace(/\D/g, '');
const BOT_NUMBER = digits(process.env.BOT_NUMBER);
const OWNERS = (process.env.OWNER_NUMBER || '').split(',').map(digits).filter(Boolean);
const TMDB_KEY = process.env.TMDB_KEY;
const TZ = process.env.TZ_NAME || 'Asia/Colombo';
if (!BOT_NUMBER || !OWNERS.length) throw new Error('Set BOT_NUMBER and OWNER_NUMBER');

// ---------- storage ----------
const DB_FILE = path.join(DATA, 'db.json');
const db = {
  settings: {
    name: 'Mamitha Fan Club 💖 | Fan Made ✨', star: 'Mamitha Baiju', tag: 'mamithabaiju',
    mode: 'manual', preview: true, limit: 5, times: [], react: '💖', channel: '', paused: false, blocked: []
  },
  queue: [], seen: [], posted: { day: '', count: 0 }, slotsDone: [], films: {}, flags: {}, nextId: 1,
  ...(fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE)) : {})
};
const S = db.settings;
const save = () => {
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db, null, 2));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
};

const now = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};

// one job at a time
let chain = Promise.resolve();
const locked = fn => (chain = chain.then(fn).catch(e => { console.error(e); return tellOwner('⚠️ ' + e.message); }));

// ---------- watermark ----------
const esc = s => s.replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);

const colorEmoji = s => esc(s).replace(/\p{Extended_Pictographic}\uFE0F?/gu, e => `<tspan stroke="none">${e}</tspan>`);

async function badge(width, credit) {
  const size = Math.max(16, Math.round(width / 24));
  const lines = [S.name, credit ? `🎥 @${credit}` : ''].filter(Boolean);
  const h = Math.round(size * 1.6 * lines.length + size * 0.4);
  const text = lines.map((line, i) => {
    const fs_ = i ? Math.round(size * 0.8) : size;
    return `<text x="50%" y="${Math.round(size * 1.35 + i * size * 1.5)}" text-anchor="middle" font-family="Noto Sans, Noto Color Emoji" font-size="${fs_}" font-weight="bold" fill="white" stroke="black" stroke-width="${Math.max(2, fs_ / 8)}" paint-order="stroke">${colorEmoji(line)}</text>`;
  }).join('');
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}">${text}</svg>`)).png().toBuffer();
}

async function stampVideo(input, output, credit) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width', '-of', 'csv=p=0', input]);
  const width = Math.min(720, parseInt(stdout, 10) || 720) & ~1;
  const png = output + '.png';
  fs.writeFileSync(png, await badge(width, credit));
  try {
    await run('ffmpeg', ['-y', '-i', input, '-i', png, '-filter_complex',
      `[0:v]scale=${width}:-2[v];[v][1:v]overlay=(W-w)/2:H-h-H*0.08`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-movflags', '+faststart', output], { maxBuffer: 20e6 });
  } finally { fs.rmSync(png, { force: true }); }
}

async function stampImage(buffer, output, credit) {
  const base = await sharp(buffer).rotate().resize({ width: 1080, withoutEnlargement: true }).jpeg().toBuffer();
  const { width, height } = await sharp(base).metadata();
  const mark = await badge(width, credit);
  const { height: mh } = await sharp(mark).metadata();
  await sharp(base).composite([{ input: mark, left: 0, top: Math.max(0, height - mh - Math.round(height * 0.05)) }])
    .jpeg({ quality: 90 }).toFile(output);
}

// ---------- TikTok (unofficial service: tikwm.com) ----------
async function tikwm(endpoint, params) {
  const r = await fetch(`https://www.tikwm.com/api/${endpoint}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(30000) });
  const j = await r.json();
  if (j.code !== 0) throw new Error('TikTok service: ' + j.msg);
  return j.data;
}

async function addVideo(v) {
  const vid = String(v.id || v.video_id);
  const author = v.author?.unique_id;
  if (db.seen.includes(vid)) return 'dup';
  if (!author) throw new Error('Creator name not found, skipped');
  if (S.blocked.includes(author.toLowerCase())) return 'blocked';
  const url = new URL(v.play, 'https://www.tikwm.com');
  const r = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (!r.ok) throw new Error('Download failed ' + r.status);
  const id = db.nextId++;
  const raw = path.join(MEDIA, `${id}.raw.mp4`);
  const out = path.join(MEDIA, `${id}.mp4`);
  fs.writeFileSync(raw, Buffer.from(await r.arrayBuffer()));
  try { await stampVideo(raw, out, author); } finally { fs.rmSync(raw, { force: true }); }
  db.seen.push(vid);
  db.seen = db.seen.slice(-3000);
  await enqueue({ id, type: 'video', file: out, caption: `${(v.title || '').slice(0, 300)}\n\n🎥 @${author} (TikTok)\n#${S.tag}` });
  return 'ok';
}

async function autoFetch() {
  const data = await tikwm('feed/search', { keywords: S.tag, count: 20 });
  const waiting = db.queue.length;
  let added = 0;
  for (const v of data.videos || []) {
    if (added >= 3 || waiting + added >= S.limit) break;
    if (!(v.duration > 0 && v.duration <= 180)) continue;
    if (await addVideo(v) === 'ok') added++;
  }
}

// ---------- queue ----------
const content = item => item.type === 'video' ? { video: { url: item.file }, caption: item.caption }
  : item.type === 'image' ? { image: { url: item.file }, caption: item.caption }
  : item.type === 'poster' ? { image: { url: item.url }, caption: item.caption }
  : { text: item.caption };

async function enqueue(item) {
  item.approved = !S.preview;
  db.queue.push(item);
  save();
  if (!item.approved) {
    await sock.sendMessage(ownerJid(), content(item));
    await tellOwner(`👆 Preview #${item.id}\n.ok ${item.id} = යවන්න\n.no ${item.id} = අයින් කරන්න`);
  } else if (!S.times.length) await postNext();
}

const reactions = new Map();

async function postNext(id) {
  if (!S.channel || S.paused) return false;
  const { day } = now();
  if (db.posted.day !== day) db.posted = { day, count: 0 };
  if (db.posted.count >= S.limit) return false;
  const i = db.queue.findIndex(q => q.approved && (!id || q.id === id));
  if (i < 0) return false;
  const item = db.queue[i];
  const sent = await sock.sendMessage(S.channel, content(item));
  if (S.react) reactions.set(sent.key.id, S.channel);
  db.queue.splice(i, 1);
  db.posted.count++;
  if (item.file) fs.rmSync(item.file, { force: true });
  save();
  return true;
}

// react once, from the bot number, when WhatsApp gives the post its server id
async function tryReact(key, update) {
  const jid = reactions.get(key?.id);
  const serverId = update?.server_id || update?.newsletterServerId || key?.server_id || key?.serverId;
  if (!jid || !serverId) return;
  reactions.delete(key.id);
  await sock.newsletterReactMessage(jid, String(serverId), S.react).catch(e => console.error('react', e.message));
}

// ---------- films & birthday (TMDB) ----------
async function tmdb(p, params = {}) {
  const r = await fetch(`https://api.themoviedb.org/3/${p}?${new URLSearchParams({ api_key: TMDB_KEY, ...params })}`, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('TMDB error ' + r.status);
  return r.json();
}

async function starInfo() {
  const found = (await tmdb('search/person', { query: S.star })).results?.[0];
  if (!found) throw new Error(`"${S.star}" TMDB එකේ නැහැ`);
  return tmdb(`person/${found.id}`, { append_to_response: 'movie_credits' });
}

const upcoming = person => person.movie_credits.cast
  .filter(m => m.release_date && m.release_date >= now().day)
  .sort((a, b) => a.release_date.localeCompare(b.release_date));

async function filmPost(m, heading) {
  const videos = (await tmdb(`movie/${m.id}/videos`)).results || [];
  const t = videos.find(v => v.site === 'YouTube' && v.type === 'Trailer');
  const caption = `${heading}\n\n🎬 *${m.title}*\n⭐ ${S.star}\n📅 ${m.release_date}` +
    (t ? `\n▶️ https://youtu.be/${t.key}` : '') + `\n\n#${S.tag}`;
  await enqueue({ id: db.nextId++, caption, ...(m.poster_path ? { type: 'poster', url: `https://image.tmdb.org/t/p/w780${m.poster_path}` } : { type: 'text' }) });
}

async function checkStar() {
  if (!TMDB_KEY) return;
  const person = await starInfo();
  const { day } = now();
  if (person.birthday?.slice(5) === day.slice(5) && db.flags.birthday !== day) {
    await enqueue({ id: db.nextId++, type: 'text', caption: `🎂 Happy Birthday ${S.star}! 💖\n\n#${S.tag}` });
    db.flags.birthday = day;
  }
  for (const m of upcoming(person)) {
    const old = db.films[m.id];
    const left = Math.round((Date.parse(m.release_date) - Date.parse(day)) / 864e5);
    let heading;
    if (!old) heading = '🆕 අලුත් film එකක්!';
    else if (old.date !== m.release_date) heading = '📢 Release date එක වෙනස් වුණා!';
    else if ([7, 1, 0].includes(left) && !old.counted.includes(left)) heading = left ? `⏳ තව දවස් ${left}යි!` : '🎉 අද release වෙනවා!';
    if (!heading) continue;
    await filmPost(m, heading);
    db.films[m.id] = { date: m.release_date, counted: [...(old?.counted || []), left] };
    save();
  }
  save();
}

// ---------- commands ----------
const HELP = `*Commands*
.setchannel <channel link>
.setname <watermark text>
.setstar <නම>
.settag <hashtag>
.mode auto | manual
.preview on | off
.limit 5
.time 09:00 20:00 | .time off
.react 💖 | .react off
.block @name | .unblock @name
.queue | .ok 3 | .no 3 | .now 3
.films
.pause | .resume | .status

TikTok link එකක් එවන්න = download
ඔයාගේ photo/video + caption ".add @creator" (ඔයාගේම නම් ".add mine")`;

async function command(msg, text) {
  const [cmd, ...args] = text.trim().split(/\s+/);
  const arg = args.join(' ');
  const done = (t = '✅ හරි') => { save(); return tellOwner(t); };
  const item = () => db.queue.find(q => q.id === Number(arg));

  switch (cmd.toLowerCase()) {
    case '.menu': case '.help': return tellOwner(HELP);
    case '.setchannel': {
      const code = arg.match(/channel\/([A-Za-z0-9_-]+)/)?.[1];
      if (!code) return tellOwner('Channel link එක දෙන්න');
      const meta = await sock.newsletterMetadata('invite', code);
      S.channel = meta.id;
      return done('✅ Channel එක set වුණා');
    }
    case '.setname': if (!arg) break; S.name = Array.from(arg).slice(0, 40).join(''); return done();
    case '.setstar':
      if (!arg) break;
      S.star = arg; S.tag = arg.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      for (const q of db.queue) if (q.file) fs.rmSync(q.file, { force: true });
      db.queue = []; db.films = {}; db.flags = {};
      done(`✅ ${S.star} (#${S.tag})`);
      return checkStar();
    case '.settag': if (!arg) break; S.tag = arg.replace(/[#\s]/g, ''); return done();
    case '.mode': if (!['auto', 'manual'].includes(arg)) break; S.mode = arg; return done();
    case '.preview': if (!['on', 'off'].includes(arg)) break; S.preview = arg === 'on'; return done();
    case '.limit': if (!(Number(arg) >= 0 && arg)) break; S.limit = Math.min(20, Math.floor(Number(arg))); return done();
    case '.time':
      if (arg !== 'off' && !(args.length && args.every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))) break;
      S.times = arg === 'off' ? [] : args; return done();
    case '.react': if (!arg) break; S.react = arg === 'off' ? '' : arg; return done();
    case '.block': case '.unblock': {
      const who = arg.replace('@', '').toLowerCase();
      if (!who) break;
      S.blocked = S.blocked.filter(b => b !== who);
      if (cmd.toLowerCase() === '.block') S.blocked.push(who);
      return done();
    }
    case '.pause': S.paused = true; return done('⏸️ නැවැත්තුවා');
    case '.resume': S.paused = false; return done('▶️ පටන් ගත්තා');
    case '.status':
      return tellOwner(`${S.name}\n⭐ ${S.star} #${S.tag}\nMode: ${S.mode}, preview: ${S.preview ? 'on' : 'off'}\nLimit: ${S.limit} (අද ${db.posted.day === now().day ? db.posted.count : 0})\nTimes: ${S.times.join(' ') || 'ok කළ ගමන්'}\nQueue: ${db.queue.length}\nChannel: ${S.channel ? 'set' : 'නැහැ'}${S.paused ? '\n⏸️ paused' : ''}`);
    case '.queue':
      return tellOwner(db.queue.map(q => `#${q.id} ${q.approved ? '✅' : '⏳'} ${q.type}`).join('\n') || 'හිස්');
    case '.ok': case '.now': {
      const q = item();
      if (!q) return tellOwner('ඒ number එක නැහැ');
      q.approved = true; save();
      if (cmd.toLowerCase() === '.now' || !S.times.length)
        return tellOwner(await postNext(q.id) ? '✅ යැව්වා' : 'Queue එකේ තියාගත්තා (channel / limit / pause බලන්න)');
      return done('✅ ඊළඟ time එකට යයි');
    }
    case '.no': {
      const q = item();
      if (!q) return tellOwner('ඒ number එක නැහැ');
      if (q.file) fs.rmSync(q.file, { force: true });
      db.queue = db.queue.filter(x => x !== q);
      return done('🗑️ අයින් කළා');
    }
    case '.films': {
      if (!TMDB_KEY) return tellOwner('TMDB_KEY එක දාලා නැහැ');
      const list = upcoming(await starInfo());
      return tellOwner(list.map(m => `🎬 ${m.title} — ${m.release_date}`).join('\n') || 'අලුත් films නැහැ');
    }
  }
  return tellOwner('වැරදියි. .menu බලන්න');
}

async function onMessage(msg) {
  const jids = [msg.key.remoteJid, msg.key.remoteJidAlt].filter(Boolean);
  if (jids.some(j => /@(g\.us|newsletter|broadcast)$/.test(j))) return;
  const allowed = jids.some(j => OWNERS.includes(j.split('@')[0].split(':')[0]));
  if (!allowed) return;
  const m = msg.message?.ephemeralMessage?.message || msg.message;
  if (!m) return;
  const text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '';

  if ((m.imageMessage || m.videoMessage) && /^\.add\b/i.test(text)) {
    const who = text.split(/\s+/)[1]?.replace('@', '');
    if (!who) return tellOwner('.add @creator හෝ .add mine කියලා දෙන්න');
    const credit = who.toLowerCase() === 'mine' ? '' : who;
    const buffer = await downloadMediaMessage(msg, 'buffer', {});
    const id = db.nextId++;
    const type = m.videoMessage ? 'video' : 'image';
    const out = path.join(MEDIA, `${id}.${type === 'video' ? 'mp4' : 'jpg'}`);
    if (type === 'video') {
      const raw = out + '.raw';
      fs.writeFileSync(raw, buffer);
      try { await stampVideo(raw, out, credit); } finally { fs.rmSync(raw, { force: true }); }
    } else await stampImage(buffer, out, credit);
    return enqueue({ id, type, file: out, caption: `${credit ? `🎥 @${credit}\n` : ''}#${S.tag}` });
  }

  const link = text.match(/https:\/\/(?:www\.|vm\.|vt\.|m\.)?tiktok\.com\/\S+/)?.[0];
  if (link && !text.startsWith('.')) {
    await tellOwner('⏳ Download වෙනවා...');
    const result = await addVideo(await tikwm('', { url: link }));
    if (result !== 'ok') await tellOwner(result === 'dup' ? 'මේක කලින් ගත්තා' : 'මේ creator block කරලා');
    return;
  }
  if (text.startsWith('.')) await command(msg, text);
}

// ---------- WhatsApp ----------
let sock, online = false;
const ownerJid = () => `${OWNERS[0]}@s.whatsapp.net`;
const tellOwner = text => sock?.sendMessage(ownerJid(), { text }).catch(e => console.error(e.message));

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(DATA, 'auth'));
  sock = makeWASocket({ auth: state, logger: pino({ level: 'warn' }), browser: Browsers.ubuntu('Chrome') });
  let asked = false;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && !state.creds.registered && !asked) {
      asked = true;
      const code = await sock.requestPairingCode(BOT_NUMBER);
      console.log(`\n===== PAIRING CODE: ${code} =====\n`);
    }
    if (connection === 'open') { online = true; console.log('Connected ✅'); }
    if (connection === 'close') {
      online = false;
      if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) {
        console.log('Logged out. Delete the auth folder and pair again.');
        fs.rmSync(path.join(DATA, 'auth'), { recursive: true, force: true });
        process.exit(1);
      }
      setTimeout(connect, 5000);
    }
  });
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    for (const msg of messages) {
      tryReact(msg.key, msg);
      const age = Date.now() / 1000 - Number(msg.messageTimestamp || 0);
      if (type === 'notify' && age < 120) locked(() => onMessage(msg));
    }
  });
  sock.ev.on('messages.update', list => list.forEach(u => tryReact(u.key, u.update)));
}

// ---------- scheduler (every minute) ----------
let busy = false;
setInterval(() => {
  if (!online || busy || S.paused) return;
  busy = true;
  locked(async () => {
    const { day, time } = now();
    db.slotsDone = db.slotsDone.filter(s => s.startsWith(day));
    for (const t of S.times) {
      const key = `${day} ${t}`;
      // a slot stays open for 10 minutes
      const late = (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) - (Number(t.slice(0, 2)) * 60 + Number(t.slice(3)));
      if (late >= 0 && late < 10 && !db.slotsDone.includes(key) && await postNext()) db.slotsDone.push(key);
    }
    if (!S.times.length) await postNext();
    if (Date.now() - (db.flags.fetched || 0) > 6 * 36e5 && S.mode === 'auto') {
      db.flags.fetched = Date.now(); save();
      await autoFetch();
    }
    if (time >= '09:00' && db.flags.checked !== day && S.channel) {
      db.flags.checked = day;
      await checkStar();
    }
    save();
  }).finally(() => { busy = false; });
}, 60000);

connect();
