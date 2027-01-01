let db, uid, me, run = 0, prompt, badgeTimer, chatTimer;
const $ = id => document.getElementById(id);
/* per-phone settings */
const pref = (key, value) => { try { return localStorage.getItem('more-' + key) ?? value; } catch { return value; } };
const keep = (key, value) => { try { localStorage.setItem('more-' + key, value); } catch {} };
const theme = name => {
  document.documentElement.dataset.theme = name;
  document.querySelector('meta[name=theme-color]').content = { light: '#ffffff', black: '#000000' }[name] || '#090b18';
};
theme(pref('theme', 'dark'));

/* tones are generated here, so there is nothing to download */
const TONES = { Chime: [[880, 0], [1319, .12]], Pop: [[420, 0], [700, .06]], Bell: [[1047, 0], [784, .18], [1047, .36]], Silent: [] };
let audio, seen;
const unlock = () => { try { audio ||= new AudioContext(); audio.resume(); } catch {} };
addEventListener('pointerdown', unlock);
function play(name = pref('tone', 'Chime')) {
  unlock();
  for (const [hz, at] of TONES[name] || []) {
    const osc = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime + at;
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(.25, t); gain.gain.exponentialRampToValueAtTime(.001, t + .35);
    osc.connect(gain).connect(audio.destination); osc.start(t); osc.stop(t + .36);
  }
}
/* push: alerts that arrive when MORE is closed */
let pushing = false;
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const server = async body => check(await db.functions.invoke('push', { body }));
async function pushOn() {
  if (!canPush() || Notification.permission !== 'granted' || pref('alerts', 'on') !== 'on') return false;
  const worker = await navigator.serviceWorker.ready;
  let sub = await worker.pushManager.getSubscription();
  if (!sub) {
    const { key } = await server({ action: 'key' });
    const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
    sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, c => c.charCodeAt(0)) });
  }
  await server({ action: 'subscribe', subscription: sub.toJSON(), silent: pref('tone', 'Chime') === 'Silent' });
  return pushing = true;
}
async function pushOff() {
  pushing = false;
  if (!canPush()) return;
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!sub) return;
  await server({ action: 'unsubscribe', subscription: sub.toJSON() }).catch(() => {});
  await sub.unsubscribe();
}
async function turnOn() {
  if (canPush()) await Notification.requestPermission();
  try { if (await pushOn()) say('Notifications are on.'); }
  catch { say('Could not turn on phone notifications. Try again.'); }
}
function alertCard() {
  if (!canPush() || Notification.permission !== 'default' || pref('alerts', 'on') !== 'on') return null;
  const card = el('div', { className: 'rightcard install' }, el('b', { textContent: 'Get alerts when MORE is closed' }),
    btn('Turn on', async () => { await turnOn(); card.remove(); }));
  return card;
}

async function alertUser(text) {
  if (pref('alerts', 'on') !== 'on') return;
  play(); say(text);
  if (!pushing && document.hidden && globalThis.Notification?.permission === 'granted') {
    const worker = await navigator.serviceWorker?.getRegistration();
    worker?.showNotification('MORE', { body: text, icon: '/icon-192.png', tag: text, silent: pref('tone', 'Chime') === 'Silent' });
  }
}
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; });

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(Boolean));
  return n;
}
const say = text => { const t = $('toast'); t.textContent = text; t.style.display = 'block'; clearTimeout(t.timer); t.timer = setTimeout(() => t.style.display = 'none', 3500); };
const btn = (text, onclick, cls = 'pill') => el('button', { type: 'button', textContent: text, className: cls, onclick });
function check({ data, error }) { if (error) throw error; return data; }
/* one action at a time per control, with errors shown */
async function act(control, job) {
  control.disabled = true;
  try { await job(); } catch (e) { say(e.code === '23505' ? 'That username is taken.' : e.message); }
  control.disabled = false;
}

async function sign(paths, bucket = 'media') {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return {};
  const data = check(await db.storage.from(bucket).createSignedUrls(list, 3600));
  return Object.fromEntries(data.map(d => [d.path, d.signedUrl]));
}
function face(p, urls, cls = 'avatar') {
  const src = urls[p?.avatar_path];
  return el('div', { className: cls }, src ? el('img', { src, alt: '' }) : (p?.display_name || 'M')[0].toUpperCase());
}
/* a normal-looking button that opens the phone's picker */
function picker(content, cls, accept, onpick) {
  const input = el('input', { type: 'file', accept, hidden: true });
  const label = el('label', { className: cls }, el('span', {}, content), input);
  input.onchange = async () => {
    const picked = input.files[0];
    if (!picked) return;
    try {
      if (picked.size > 52428800) throw Error('Files must be under 25 MB.');
      const copy = new File([await picked.arrayBuffer()], picked.name, { type: picked.type });
      onpick(copy, input);
    } catch (e) {
      say(e.message.includes('25 MB') ? e.message : 'Could not read that file. Save it to your phone, then choose it again.');
      input.value = '';
    }
  };
  return label;
}
/* try both ways a browser can open a picture; null if neither works */
async function decode(file) {
  try { return await createImageBitmap(file); } catch {}
  const image = new Image(), url = URL.createObjectURL(file);
  try { image.src = url; await image.decode(); return image.naturalWidth ? image : null; }
  catch { return null; }
  finally { URL.revokeObjectURL(url); }
}
/* phone photos are large: resize to 1440px JPEG before upload */
async function shrink(file) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  const image = await decode(file);
  if (!image) {
    if (/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
    throw Error('Your phone’s browser cannot open this picture. Take a screenshot of it and share that.');
  }
  const scale = Math.min(1, 1440 / Math.max(image.width, image.height));
  const canvas = el('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.85));
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
}
async function upload(original, bucket = 'media', folder = uid) {
  const file = await shrink(original);
  if (!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(file.type)) throw Error('Use a JPG, PNG, WEBP, GIF, MP4, WEBM or MOV file.');
  if (file.size > 26214400) throw Error('Files must be under 25 MB.');
  const path = folder + '/' + crypto.randomUUID();
  check(await db.storage.from(bucket).upload(path, file, { contentType: file.type }));
  return path;
}
function needProfile() {
  if (me) return false;
  say('Set up your profile first.');
  go('edit');
  return true;
}
const media = (post, urls, controls = true) => !post.media_path ? null :
  post.media_type === 'video' ? el('video', { src: urls[post.media_path] + '#t=0.1', controls, playsInline: true, preload: 'metadata' })
  : el('img', { src: urls[post.media_path], alt: 'Post photo', loading: 'lazy' });

const FIELDS = 'id,body,media_path,media_type,created_at,user_id,author:profiles!posts_user_id_fkey(id,username,display_name,avatar_path),likes(user_id),comments(id)';
const posts = () => db.from('posts').select(FIELDS).order('created_at', { ascending: false }).limit(30);

const ago = time => {
  const m = Math.max(0, Math.floor((Date.now() - new Date(time)) / 60000));
  return m < 1 ? 'Just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.floor(m / 60) + ' h ago'
    : new Date(time).toLocaleDateString([], { day: 'numeric', month: 'long' });
};
function card(post, urls) {
  let liked = post.likes.some(l => l.user_id === uid), count = post.likes.length;
  const like = btn('', () => act(like, async () => {
    if (needProfile()) return;
    check(liked ? await db.from('likes').delete().eq('post_id', post.id).eq('user_id', uid)
      : await db.from('likes').insert({ post_id: post.id, user_id: uid }));
    liked = !liked; count += liked ? 1 : -1; paint();
  }), 'like');
  const paint = () => { like.textContent = (liked ? '♥ ' : '♡ ') + count; like.classList.toggle('liked', liked); };
  paint();
  let total = post.comments.length;
  const box = el('div', { className: 'comments', hidden: true });
  const list = el('div');
  const input = el('input', { placeholder: 'Add a comment…', maxLength: 300, required: true });
  const form = el('form', { className: 'row' }, input, el('button', { className: 'pill', textContent: 'Send' }));
  box.append(list, form);
  const talk = btn('◯ ' + total, () => act(talk, async () => {
    box.hidden = !box.hidden;
    if (box.hidden) return;
    const rows = check(await db.from('comments').select('body,author:profiles!comments_user_id_fkey(id,username)').eq('post_id', post.id).order('created_at').limit(100));
    list.replaceChildren(...rows.map(c => el('p', {}, btn('@' + c.author.username, () => go('profile', c.author.id), 'link'), ' ' + c.body)));
  }), 'talk');
  form.onsubmit = e => {
    e.preventDefault();
    act(form.lastChild, async () => {
      const body = input.value.trim();
      if (!body || needProfile()) return;
      check(await db.from('comments').insert({ post_id: post.id, user_id: uid, body }));
      input.value = ''; talk.textContent = '◯ ' + ++total;
      list.append(el('p', {}, el('b', { textContent: '@' + me.username }), ' ' + body));
    });
  };
  const share = btn('↗ Share', async () => {
    const url = location.origin, text = post.body || 'See this on MORE';
    try { navigator.share ? await navigator.share({ text, url }) : (await navigator.clipboard.writeText(url), say('Link copied.')); } catch {}
  }, 'share');
  const who = el('button', { type: 'button', className: 'posttop link', onclick: () => go('profile', post.author.id) },
    face(post.author, urls), el('span', {}, el('b', { textContent: post.author.username }),
      null));
  /* Instagram order: who, picture, actions, caption, time */
  const picture = media(post, urls);
  const caption = post.body && el('p', { className: picture ? 'caption' : 'words' }, picture && el('b', { textContent: post.author.username + ' ' }), post.body);
  const actions = el('div', { className: 'actions' }, like, talk, share);
  return el('article', { className: 'post' }, who, picture || caption, actions, picture && caption, box,
    el('time', { textContent: ago(post.created_at) }));
}
const signPosts = rows => sign(rows.flatMap(p => [p.media_path, p.author.avatar_path]));

function followButton(id, following, after, back) {
  const b = btn('', () => act(b, async () => {
    if (needProfile()) return;
    check(following ? await db.from('follows').delete().eq('follower_id', uid).eq('followee_id', id)
      : await db.from('follows').insert({ follower_id: uid, followee_id: id }));
    following = !following; paint(); after?.(following ? 1 : -1);
  }));
  const paint = () => b.textContent = following ? 'Following' : back ? 'Follow back' : 'Follow';
  paint();
  return b;
}
function installCard() {
  if (installed()) return null;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return el('div', { className: 'rightcard install' }, el('b', { textContent: 'Get the MORE app' }),
    btn('Install', async () => {
      if (prompt) { prompt.prompt(); prompt = null; }
      else say(ios ? 'In Safari tap Share, then “Add to Home Screen”.' : 'Open your browser menu, then tap “Install app” or “Add to Home screen”.');
    }));
}

async function home() {
  const rows = check(await posts()), urls = await signPosts(rows);
  return [alertCard(), installCard(), ...rows.map(p => card(p, urls)), !rows.length && el('p', { textContent: 'No posts yet. Tap Create to share the first one.' })];
}
const topbar = (title, back, right) => el('div', { className: 'topbar' }, btn('←', back, 'link back'), el('b', { textContent: title }), right || el('span'));

async function create() {
  if (needProfile()) return [];
  let chosen;
  const preview = el('div', { className: 'preview' }, el('span', { className: 'plus', textContent: '＋' }), el('span', { textContent: 'Add photo or video' }));
  const choose = picker(preview, 'drop', 'image/*,video/*', file => {
    chosen = file;
    const src = URL.createObjectURL(file);
    preview.replaceChildren(file.type.startsWith('video') ? el('video', { src, muted: true, controls: true, playsInline: true }) : el('img', { src, alt: 'Your selection' }));
    status.textContent = 'Tap the picture to change it.';
  });
  const text = el('textarea', { placeholder: 'Write a caption, or just share your thoughts…', maxLength: 500, rows: 4 });
  const status = el('div', { className: 'status' });
  const send = el('button', { className: 'auth-submit', textContent: 'Share' });
  const form = el('form', { id: 'composer' }, choose, text, send, status);
  form.onsubmit = async e => {
    e.preventDefault();
    const body = text.value.trim();
    if (!body && !chosen) return status.textContent = 'Add a photo, video or some words.';
    send.disabled = true; status.textContent = 'Sharing… keep this screen open.';
    try {
      const path = chosen ? await upload(chosen) : null;
      check(await db.from('posts').insert({ user_id: uid, body, media_path: path, media_type: chosen ? chosen.type.split('/')[0] : null }));
      go('home');
    } catch (error) { status.textContent = 'Not shared: ' + error.message; send.disabled = false; }
  };
  return [topbar('New post', () => go('home')), form];
}

async function explore(query = '') {
  const q = query.replace(/[^\p{L}\p{N}_ ]/gu, '').trim();
  const input = el('input', { placeholder: 'Search people and posts…', value: q, type: 'search' });
  const form = el('form', { className: 'row', onsubmit: e => { e.preventDefault(); go('explore', input.value); } }, input, el('button', { className: 'pill', textContent: 'Search' }));
  let people = db.from('profiles').select('id,username,display_name,avatar_path').neq('id', uid).order('created_at', { ascending: false }).limit(20);
  let found = posts();
  if (q) { people = people.or(`username.ilike.%${q}%,display_name.ilike.%${q}%`); found = found.ilike('body', `%${q}%`); }
  const [p, rows, mine, fans] = await Promise.all([people.then(check), found.then(check), db.from('follows').select('followee_id').eq('follower_id', uid).then(check),
    db.from('follows').select('follower_id').eq('followee_id', uid).then(check)]);
  const urls = await sign([...p.map(x => x.avatar_path), ...rows.flatMap(x => [x.media_path, x.author.avatar_path])]);
  return [form, el('h3', { textContent: 'People' }), ...p.map(x => el('div', { className: 'person' }, face(x, urls),
    btn(x.display_name + ' @' + x.username, () => go('profile', x.id), 'link'),
    followButton(x.id, mine.some(m => m.followee_id === x.id), null, fans.some(f => f.follower_id === x.id)))),
    !p.length && el('p', { textContent: 'No people found.' }),
    el('h3', { textContent: q ? 'Posts' : 'Latest posts' }), ...rows.map(x => card(x, urls)), !rows.length && el('p', { textContent: 'No posts found.' })];
}

function editForm() {
  const name = el('input', { placeholder: 'Username', value: me?.username || '', maxLength: 20, required: true, autocapitalize: 'none' });
  const hint = el('div', { className: 'status' });
  const display = el('input', { placeholder: 'Display name', value: me?.display_name || '', maxLength: 50, required: true });
  const bio = el('textarea', { placeholder: 'Bio', value: me?.bio || '', maxLength: 160 });
  const save = el('button', { className: 'auth-submit', textContent: 'Save profile' });
  name.oninput = () => {
    const v = name.value = name.value.toLowerCase().trim();
    clearTimeout(name.timer);
    hint.textContent = /^[a-z0-9_]{3,20}$/.test(v) ? 'Checking…' : 'Use 3–20 letters, numbers or _';
    if (hint.textContent !== 'Checking…') return;
    name.timer = setTimeout(async () => {
      const { data, error } = await db.from('profiles').select('id').eq('username', v).maybeSingle();
      if (name.value === v) hint.textContent = error ? 'Could not check.' : !data || data.id === uid ? '✓ Available' : '✗ Taken';
    }, 400);
  };
  const form = el('form', {}, name, hint, display, bio, save);
  form.onsubmit = e => {
    e.preventDefault();
    act(save, async () => {
      if (!/^[a-z0-9_]{3,20}$/.test(name.value)) return say('Check your username.');
      const row = { id: uid, username: name.value, display_name: display.value.trim(), bio: bio.value.trim() };
      check(await db.from('profiles').upsert(row));
      await loadMe(); say('Profile saved.'); go('profile');
    });
  };
  return form;
}

/* move and zoom inside a grid; nothing is saved until Save */
async function cropper(file) {
  const image = await decode(file);
  if (!image) throw Error('Your phone’s browser cannot open this picture. Take a screenshot of it and share that.');
  const size = 640, canvas = el('canvas', { width: size, height: size });
  const zoom = el('input', { type: 'range', min: 1, max: 4, step: 0.01, value: 1, ariaLabel: 'Zoom' });
  let x = 0, y = 0, from;
  const draw = () => {
    const scale = Math.max(size / image.width, size / image.height) * Number(zoom.value);
    const w = image.width * scale, h = image.height * scale;
    const mx = (w - size) / 2, my = (h - size) / 2;
    x = Math.min(mx, Math.max(-mx, x)); y = Math.min(my, Math.max(-my, y));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
    ctx.drawImage(image, x - mx, y - my, w, h);
  };
  canvas.onpointerdown = e => { from = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); };
  canvas.onpointermove = e => {
    if (!from) return;
    const ratio = size / canvas.clientWidth;
    x += (e.clientX - from[0]) * ratio; y += (e.clientY - from[1]) * ratio;
    from = [e.clientX, e.clientY]; draw();
  };
  canvas.onpointerup = canvas.onpointercancel = () => from = null;
  zoom.oninput = draw;
  const status = el('div', { className: 'status' });
  const cancel = btn('Cancel', () => shade.remove());
  const save = btn('Save', async () => {
    save.disabled = cancel.disabled = true; status.textContent = 'Saving…';
    try {
      const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.9));
      const path = await upload(new File([blob], 'avatar.jpg', { type: 'image/jpeg' }));
      check(await db.from('profiles').update({ avatar_path: path }).eq('id', uid));
      await loadMe(); say('Profile photo updated.'); go('profile');
    } catch (error) { status.textContent = 'Photo not saved: ' + error.message; save.disabled = cancel.disabled = false; }
  }, 'pill primary');
  const shade = el('div', { className: 'shade' }, el('div', { className: 'sheet crop' },
    el('b', { textContent: 'Move and zoom' }), el('div', { className: 'cropbox' }, canvas), zoom,
    el('div', { className: 'row' }, cancel, save), status));
  $('view').append(shade);
  draw();
}

function avatarPicker(person, urls, cls, content) {
  const status = el('div', { className: 'status' });
  const pick = picker(content || el('span', { className: 'avwrap' }, face(person, urls, 'avatar big'), el('i', { textContent: '＋' })), cls, 'image/*', async (file, input) => {
    input.value = ''; status.textContent = '';
    try { await cropper(file); } catch (error) { status.textContent = error.message; }
  });
  return [pick, status];
}

async function edit() {
  const urls = await sign([me?.avatar_path]);
  const photo = me ? avatarPicker(me, urls, 'changephoto', el('span', {}, face(me, urls, 'avatar big'), el('em', { textContent: 'Change photo' }))) : [];
  return [topbar(me ? 'Edit profile' : 'Set up your profile', () => go('profile')), ...photo, editForm()];
}

function sheet(...items) {
  const shade = el('div', { className: 'shade', onclick: e => { if (e.target === shade) shade.remove(); } },
    el('div', { className: 'sheet' }, ...items, btn('Cancel', () => shade.remove(), 'item')));
  $('view').append(shade);
}

function choices(title, options, current, pick) {
  const row = el('div', { className: 'choices' }, ...options.map(([value, label]) => {
    const b = btn(label, () => { [...row.children].forEach(c => c.classList.remove('on')); b.classList.add('on'); pick(value); });
    if (value === current) b.classList.add('on');
    return b;
  }));
  return el('section', { className: 'rightcard' }, el('h3', { textContent: title }), row);
}
async function settings() {
  const note = el('div', { className: 'status' });
  const explain = () => {
    const state = globalThis.Notification?.permission;
    note.textContent = pref('alerts', 'on') !== 'on' ? 'Notifications are off.'
      : !canPush() ? 'Sounds play inside MORE. For alerts when it is closed, install MORE first (iPhone needs iOS 16.4 or later).'
      : state === 'denied' ? 'Blocked. Allow notifications for this site in your browser settings.'
      : pushing ? 'On. Alerts arrive even when MORE is closed, with your phone’s own sound.'
      : 'Tap On to get alerts when MORE is closed.';
  };
  const alerts = choices('Notifications', [['on', 'On'], ['off', 'Off']], pref('alerts', 'on'), async value => {
    keep('alerts', value);
    if (value === 'on') await turnOn(); else await pushOff().catch(() => {});
    explain();
  });
  alerts.append(note); explain();
  return [topbar('Settings', () => go('profile')),
    choices('Theme', [['dark', 'Midnight blue'], ['black', 'Black'], ['light', 'Light']], pref('theme', 'dark'), v => { keep('theme', v); theme(v); }),
    alerts,
    choices('Notification tone', Object.keys(TONES).map(t => [t, t]), pref('tone', 'Chime'), t => { keep('tone', t); play(t); pushOn().catch(() => {}); })];
}

async function profile(id = uid) {
  const own = id === uid;
  const p = check(await db.from('profiles').select('*').eq('id', id).maybeSingle());
  const menu = () => {
    const out = btn('Log out', () => act(out, async () => { await pushOff().catch(() => {}); check(await db.auth.signOut()); }), 'item danger');
    sheet(btn('⚙ Settings and notifications', () => go('settings'), 'item'), installCard(), out);
  };
  if (!p) return [topbar('Set up your profile', () => go('home'), btn('☰', menu, 'link menu')), editForm()];
  const count = col => db.from('follows').select('*', { count: 'exact', head: true }).eq(col, id);
  const [a, b, mine, rows] = await Promise.all([count('followee_id'), count('follower_id'),
    db.from('follows').select('followee_id').eq('follower_id', uid).eq('followee_id', id).then(check),
    posts().eq('user_id', id).then(check)]);
  check(a); check(b);
  const urls = await sign([p.avatar_path, ...rows.map(r => r.media_path)]);
  const back = !own && check(await db.from('follows').select('follower_id').eq('follower_id', id).eq('followee_id', uid)).length > 0;
  let followers = a.count;
  const stat = (n, label) => el('div', {}, el('b', { textContent: n }), el('small', { textContent: label }));
  const fans = stat(followers, 'followers');
  const body = el('div');
  const openPost = r => () => go('post', r.id);
  const withMedia = rows.filter(r => r.media_path), written = rows.filter(r => !r.media_path);
  const tabs = el('div', { className: 'tabs' });
  const show = text => {
    [...tabs.children].forEach((t, i) => t.classList.toggle('on', i === (text ? 1 : 0)));
    body.replaceChildren(...(text
      ? (written.length ? written.map(r => card(r, urls)) : [el('p', { className: 'empty', textContent: 'No text posts yet.' })])
      : (withMedia.length ? [el('div', { className: 'grid' }, ...withMedia.map(r => el('button', { type: 'button', onclick: openPost(r), ariaLabel: 'Open post' }, media(r, urls, false), r.media_type === 'video' && el('i', { textContent: '▶' }))))]
        : [el('p', { className: 'empty', textContent: 'No photos or videos yet.' })])));
  };
  tabs.append(btn('▦ Posts', () => show(false), 'tab'), btn('≡ Text', () => show(true), 'tab'));
  show(!withMedia.length && written.length > 0);
  const share = async () => {
    try { navigator.share ? await navigator.share({ title: p.display_name + ' on MORE', url: location.origin }) : (await navigator.clipboard.writeText(location.origin), say('Link copied.')); } catch {}
  };
  const [pick, pickStatus] = own ? avatarPicker(p, urls, 'avpick') : [face(p, urls, 'avatar big')];
  return [topbar(p.username, () => go('home'), own && btn('☰', menu, 'link menu')),
    el('header', { className: 'phead' }, pick, stat(rows.length === 30 ? '30+' : rows.length, 'posts'), fans, stat(b.count, 'following')),
    pickStatus, el('b', { textContent: p.display_name }), el('p', { className: 'bio', textContent: p.bio }),
    el('div', { className: 'row pactions' }, ...(own ? [btn('Edit profile', () => go('edit')), btn('Share profile', share)]
      : [followButton(id, mine.length > 0, d => fans.firstChild.textContent = followers += d, back), btn('Message', () => go('chat', id))])),
    tabs, body];
}

async function post(id) {
  const r = check(await posts().eq('id', id).maybeSingle());
  if (!r) return [topbar('Post', () => go('home'))];
  return [topbar('Post', () => go('profile', r.user_id)), card(r, await signPosts([r]))];
}

const PERSON = 'id,username,display_name,avatar_path';
async function badge() {
  if (!uid) return;
  const id = uid;
  const [unread, fans, talk] = await Promise.all([
    db.from('messages').select('id', { count: 'exact' }).eq('recipient_id', id).is('read_at', null).order('id', { ascending: false }).limit(1),
    db.from('follows').select('*', { count: 'exact', head: true }).eq('followee_id', id),
    db.from('comments').select('id,post:posts!inner(user_id)', { count: 'exact', head: true }).eq('post.user_id', id).neq('user_id', id)]);
  if (id !== uid || unread.error || fans.error || talk.error) return;
  document.querySelectorAll('[data-nav=Inbox]').forEach(b => b.dataset.badge = unread.count || '');
  const now = { message: unread.data[0]?.id || 0, fans: fans.count, talk: talk.count };
  if (seen) {
    if (now.message > seen.message) alertUser('You have a new message');
    else if (now.fans > seen.fans) alertUser('You have a new follower');
    else if (now.talk > seen.talk) alertUser('New comment on your post');
    now.message = Math.max(now.message, seen.message);
  }
  seen = now;
}
function every(job, view = run) {
  if (view !== run) return;
  chatTimer = setInterval(() => { if (!document.hidden) job().catch(() => {}); }, 5000);
}

async function inbox() {
  const box = el('div');
  const view = run;
  let seen;
  const load = async () => {
    const [rows, choices, following, fans] = await Promise.all([
      db.from('messages').select('id,sender_id,recipient_id,body,read_at').or(`sender_id.eq.${uid},recipient_id.eq.${uid}`).order('id', { ascending: false }).limit(200).then(check),
      db.from('chat_choices').select('other_id,accepted').eq('user_id', uid).then(check),
      db.from('follows').select('followee_id').eq('follower_id', uid).then(check),
      db.from('follows').select('follower_id').eq('followee_id', uid).then(check)]);
    const key = JSON.stringify([rows, choices]);
    if (key === seen) return;
    const chats = new Map();
    for (const m of rows) {
      const other = m.sender_id === uid ? m.recipient_id : m.sender_id;
      const c = chats.get(other) || { last: m, unread: 0, mine: false };
      if (m.sender_id === uid) c.mine = true; else if (!m.read_at) c.unread++;
      chats.set(other, c);
    }
    const people = chats.size ? check(await db.from('profiles').select(PERSON).in('id', [...chats.keys()])) : [];
    const urls = await sign(people.map(x => x.avatar_path));
    const requests = [], open = [];
    for (const [id, c] of chats) {
      const person = people.find(x => x.id === id), choice = choices.find(x => x.other_id === id);
      if (!person || choice?.accepted === false) continue;
      const mutual = following.some(f => f.followee_id === id) && fans.some(f => f.follower_id === id);
      const row = el('button', { type: 'button', className: 'person link chatrow', onclick: () => go('chat', id) }, face(person, urls),
        el('span', {}, el('b', { textContent: person.display_name }), el('small', { textContent: (c.last.sender_id === uid ? 'You: ' : '') + (c.last.body.slice(0, 40) || 'Photo or video') })),
        c.unread > 0 && el('em', { textContent: c.unread }));
      (c.mine || choice || mutual ? open : requests).push(row);
    }
    seen = key;
    box.replaceChildren(...[requests.length && el('h3', { textContent: 'Message requests (' + requests.length + ')' }), ...requests,
      el('h3', { textContent: 'Chats' }), ...open,
      !open.length && el('p', { textContent: 'No chats yet. Open someone’s profile and tap Message.' })].filter(Boolean));
  };
  await load();
  every(load, view);
  return [el('h2', { textContent: 'Inbox' }), btn('Find people', () => go('explore')), box];
}

const clock = d => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const stamp = d => (new Date(d).toDateString() === new Date().toDateString() ? 'Today ' : new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short' }) + ', ') + clock(d);
async function chat(other) {
  if (needProfile()) return [];
  const view = run;
  const person = check(await db.from('profiles').select(PERSON).eq('id', other).maybeSingle());
  const avatar = await sign([person.avatar_path]);
  const list = el('div', { className: 'thread' }), bar = el('div', { className: 'request', hidden: true });
  const urls = {};
  let last;
  const choose = accepted => async () => {
    check(await db.from('chat_choices').upsert({ user_id: uid, other_id: other, accepted }));
    go(accepted ? 'chat' : 'inbox', other);
  };
  const toEnd = () => { list.scrollTop = list.scrollHeight; };
  const draw = rows => {
    const gap = (a, b) => !a || !b || new Date(b.created_at) - new Date(a.created_at) > 900000;
    list.replaceChildren(...rows.flatMap((m, i) => {
      const mine = m.sender_id === uid, before = rows[i - 1], after = rows[i + 1];
      const first = gap(before, m) || before.sender_id !== m.sender_id;
      const end = gap(m, after) || after.sender_id !== m.sender_id;
      const content = m.media_path ? media(m, urls) : el('span', { textContent: m.body });
      if (m.media_path) content.onload = content.onloadedmetadata = toEnd;
      const line = el('div', { className: 'msg' + (mine ? ' mine' : '') + (first ? ' first' : '') + (end ? ' end' : ''), title: stamp(m.created_at) },
        !mine && (end ? face(person, avatar) : el('span', { className: 'gap' })),
        el('div', { className: 'stack' }, m.media_path && content, (!m.media_path || m.body) && el('div', { className: 'bubble' + (mine ? ' mine' : '') }, m.media_path ? m.body : content)));
      return [gap(before, m) && el('div', { className: 'when', textContent: stamp(m.created_at) }), line,
        mine && !after && el('div', { className: 'seen', textContent: m.read_at ? 'Seen' : 'Delivered' })].filter(Boolean);
    }));
    if (!rows.length) list.append(face(person, avatar, 'avatar big'), el('div', { className: 'when', textContent: 'Say hello to ' + person.display_name }));
  };
  const load = async () => {
    const rows = check(await db.from('messages').select('*').or(`and(sender_id.eq.${uid},recipient_id.eq.${other}),and(sender_id.eq.${other},recipient_id.eq.${uid})`).order('id', { ascending: false }).limit(100)).reverse();
    const key = rows.at(-1)?.id + ':' + rows.filter(m => m.read_at).length;
    if (view !== run || key === last) return;
    Object.assign(urls, await sign(rows.map(m => m.media_path).filter(x => x && !urls[x]), 'chat'));
    last = key;
    draw(rows);
    check(await db.from('messages').update({ read_at: new Date().toISOString() }).eq('recipient_id', uid).eq('sender_id', other).is('read_at', null));
    badge();
    setTimeout(toEnd, 50);
  };
  const [choice, sent, following, fan] = await Promise.all([
    db.from('chat_choices').select('accepted').eq('user_id', uid).eq('other_id', other).maybeSingle().then(check),
    db.from('messages').select('id').eq('sender_id', uid).eq('recipient_id', other).limit(1).then(check),
    db.from('follows').select('followee_id').eq('follower_id', uid).eq('followee_id', other).then(check),
    db.from('follows').select('follower_id').eq('follower_id', other).eq('followee_id', uid).then(check)]);
  await load();
  const got = list.querySelector('.bubble:not(.mine), .msg:not(.mine)');
  if (got && (choice?.accepted === false || (!choice && !sent.length && !(following.length && fan.length)))) {
    bar.hidden = false;
    const yes = btn('Accept', () => act(yes, choose(true)), 'pill primary'), no = btn('Decline', () => act(no, choose(false)));
    bar.append(el('p', { textContent: choice ? 'You declined this person. Accept to let them message you again.' : person.display_name + ' wants to message you.' }), el('div', { className: 'row' }, yes, no));
  }
  const text = el('input', { placeholder: 'Message…', maxLength: 1000, autocomplete: 'off' });
  let attached;
  const chip = el('div', { className: 'status' });
  const clear = () => { attached = null; chip.replaceChildren(); ready(); };
  const ready = () => { send.hidden = !attached && !text.value.trim(); };
  const chosen = (f, input) => {
    attached = f; input.value = ''; menu.hidden = true;
    const video = f.type.startsWith('video'), src = URL.createObjectURL(f);
    chip.replaceChildren(el(video ? 'video' : 'img', { src, className: 'thumb' }), (video ? 'Video' : 'Photo') + ' ready to send ', btn('Remove', clear, 'link'));
    ready();
  };
  const menu = el('div', { className: 'plusmenu', hidden: true }, picker('🖼 Photo', 'item', 'image/*', chosen), picker('🎬 Video', 'item', 'video/*', chosen));
  const plus = btn('+', () => { menu.hidden = !menu.hidden; }, 'plusbtn');
  plus.ariaLabel = 'Add photo or video';
  const send = el('button', { className: 'pill send', textContent: '↑', ariaLabel: 'Send', hidden: true });
  text.oninput = ready;
  const form = el('form', { className: 'chatbar' }, chip, el('div', { className: 'row' }, el('div', { className: 'attach' }, plus, menu), text, send));
  form.onsubmit = e => {
    e.preventDefault();
    act(send, async () => {
      const f = attached, body = text.value.trim();
      if (!body && !f) return;
      send.textContent = '…';
      try {
        const path = f ? await upload(f, 'chat', uid + '/' + other) : null;
        check(await db.from('messages').insert({ sender_id: uid, recipient_id: other, body, media_path: path, media_type: f ? f.type.split('/')[0] : null }));
        text.value = ''; clear();
        await load();
      } catch (error) {
        if (!/row-level security/i.test(error.message)) throw error;
        say('Not sent. You can send one request until they reply or accept.');
      } finally { send.textContent = '↑'; }
    });
  };
  every(load, view);
  const head = el('div', { className: 'chathead' }, btn('‹', () => go('inbox'), 'link back'), face(person, avatar),
    el('button', { type: 'button', className: 'link', onclick: () => go('profile', other) }, el('b', { textContent: person.display_name }), el('small', { textContent: '@' + person.username })));
  setTimeout(toEnd, 100);
  return [el('div', { className: 'chatscreen' }, head, list, bar, form)];
}
const views = { home, explore, profile, inbox, chat, create, edit, post, settings };

async function go(name, arg) {
  const mine = ++run, view = $('view');
  clearInterval(chatTimer);
  view.replaceChildren(el('p', { textContent: 'Loading…' }));
  window.scrollTo(0, 0);
  document.querySelectorAll('.nav [data-nav], .mobilebar [data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav.toLowerCase() === name));
  try {
    const nodes = await views[name](arg);
    if (mine === run) view.replaceChildren(...nodes.filter(Boolean));
  } catch (e) {
    if (mine === run) view.replaceChildren(el('p', { textContent: 'Could not load: ' + e.message }), btn('Try again', () => go(name, arg)));
  }
}
async function loadMe() {
  const id = uid;
  const data = check(await db.from('profiles').select('*').eq('id', id).maybeSingle());
  if (id !== uid) return;
  me = data;
  const urls = await sign([me?.avatar_path]);
  $('topAvatar').replaceWith(Object.assign(face(me, urls), { id: 'topAvatar' }));
}

export async function start(client, user) {
  if (uid === user.id) return;
  db = client; uid = user.id; me = null; seen = null;
  document.querySelectorAll('[data-nav]').forEach(b => b.onclick = async () => {
    const to = b.dataset.nav.toLowerCase();
    go(to);
  });
  $('profileButton').onclick = () => go('profile');
  $('search').onkeydown = e => { if (e.key === 'Enter') go('explore', e.target.value); };
  try { await loadMe(); } catch (e) { say('Could not load your profile.'); }
  go('home');
  pushOn().catch(() => {});
  badge();
  clearInterval(badgeTimer);
  badgeTimer = setInterval(badge, 10000);
}
export function stop() { clearInterval(badgeTimer); clearInterval(chatTimer); uid = me = null; run++; $('view')?.replaceChildren(); }
