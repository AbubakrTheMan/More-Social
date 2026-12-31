let db, uid, me, run = 0, prompt;
const $ = id => document.getElementById(id);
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

async function sign(paths) {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return {};
  const data = check(await db.storage.from('media').createSignedUrls(list, 3600));
  return Object.fromEntries(data.map(d => [d.path, d.signedUrl]));
}
function face(p, urls, cls = 'avatar') {
  const src = urls[p?.avatar_path];
  return el('div', { className: cls }, src ? el('img', { src, alt: '' }) : (p?.display_name || 'M')[0].toUpperCase());
}
async function upload(file) {
  if (!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(file.type)) throw Error('Use a JPG, PNG, WEBP, GIF, MP4, WEBM or MOV file.');
  if (file.size > 26214400) throw Error('Files must be under 25 MB.');
  const path = uid + '/' + crypto.randomUUID();
  check(await db.storage.from('media').upload(path, file, { contentType: file.type }));
  return path;
}
function needProfile() {
  if (me) return false;
  say('Set up your profile first.');
  go('profile');
  return true;
}
const media = (post, urls, controls = true) => !post.media_path ? null :
  post.media_type === 'video' ? el('video', { src: urls[post.media_path] + '#t=0.1', controls, playsInline: true, preload: 'metadata' })
  : el('img', { src: urls[post.media_path], alt: 'Post photo', loading: 'lazy' });

const FIELDS = 'id,body,media_path,media_type,created_at,user_id,author:profiles!posts_user_id_fkey(id,username,display_name,avatar_path),likes(user_id),comments(id)';
const posts = () => db.from('posts').select(FIELDS).order('created_at', { ascending: false }).limit(30);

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
  const talk = btn('💬 ' + total, () => act(talk, async () => {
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
      input.value = ''; talk.textContent = '💬 ' + ++total;
      list.append(el('p', {}, el('b', { textContent: '@' + me.username }), ' ' + body));
    });
  };
  const share = btn('↗ Share', async () => {
    const url = location.origin, text = post.body || 'See this on MORE';
    try { navigator.share ? await navigator.share({ text, url }) : (await navigator.clipboard.writeText(url), say('Link copied.')); } catch {}
  }, 'share');
  const who = el('button', { type: 'button', className: 'posttop link', onclick: () => go('profile', post.author.id) },
    face(post.author, urls), el('span', {}, el('b', { textContent: post.author.display_name }),
      el('small', { textContent: ' @' + post.author.username + ' · ' + new Date(post.created_at).toLocaleDateString() })));
  return el('article', { className: 'post' }, who, post.body && el('p', { textContent: post.body }), media(post, urls),
    el('div', { className: 'actions' }, like, talk, share), box);
}
const signPosts = rows => sign(rows.flatMap(p => [p.media_path, p.author.avatar_path]));

function followButton(id, following, after) {
  const b = btn('', () => act(b, async () => {
    if (needProfile()) return;
    check(following ? await db.from('follows').delete().eq('follower_id', uid).eq('followee_id', id)
      : await db.from('follows').insert({ follower_id: uid, followee_id: id }));
    following = !following; paint(); after?.(following ? 1 : -1);
  }));
  const paint = () => b.textContent = following ? 'Following' : 'Follow';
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
  const text = el('textarea', { placeholder: 'What’s happening?', maxLength: 500, rows: 3 });
  const file = el('input', { type: 'file', accept: 'image/*,video/*' });
  const send = el('button', { className: 'auth-submit', textContent: 'Post' });
  const form = el('form', { className: 'post', id: 'composer' }, text, file, send);
  form.onsubmit = e => {
    e.preventDefault();
    act(send, async () => {
      const f = file.files[0], body = text.value.trim();
      if (!body && !f) return say('Write something or choose a photo or video.');
      if (needProfile()) return;
      send.textContent = 'Posting…';
      try {
        const path = f ? await upload(f) : null;
        check(await db.from('posts').insert({ user_id: uid, body, media_path: path, media_type: f ? f.type.split('/')[0] : null }));
        go('home');
      } finally { send.textContent = 'Post'; }
    });
  };
  const rows = check(await posts()), urls = await signPosts(rows);
  return [installCard(), form, ...rows.map(p => card(p, urls)), !rows.length && el('p', { textContent: 'No posts yet.' })];
}

async function explore(query = '') {
  const q = query.replace(/[^\p{L}\p{N}_ ]/gu, '').trim();
  const input = el('input', { placeholder: 'Search people and posts…', value: q, type: 'search' });
  const form = el('form', { className: 'row', onsubmit: e => { e.preventDefault(); go('explore', input.value); } }, input, el('button', { className: 'pill', textContent: 'Search' }));
  let people = db.from('profiles').select('id,username,display_name,avatar_path').neq('id', uid).order('created_at', { ascending: false }).limit(20);
  let found = posts();
  if (q) { people = people.or(`username.ilike.%${q}%,display_name.ilike.%${q}%`); found = found.ilike('body', `%${q}%`); }
  const [p, rows, mine] = await Promise.all([people.then(check), found.then(check), db.from('follows').select('followee_id').eq('follower_id', uid).then(check)]);
  const urls = await sign([...p.map(x => x.avatar_path), ...rows.flatMap(x => [x.media_path, x.author.avatar_path])]);
  return [form, el('h3', { textContent: 'People' }), ...p.map(x => el('div', { className: 'person' }, face(x, urls),
    btn(x.display_name + ' @' + x.username, () => go('profile', x.id), 'link'),
    followButton(x.id, mine.some(m => m.followee_id === x.id)))),
    !p.length && el('p', { textContent: 'No people found.' }),
    el('h3', { textContent: q ? 'Posts' : 'Latest posts' }), ...rows.map(x => card(x, urls)), !rows.length && el('p', { textContent: 'No posts found.' })];
}

function editor() {
  const name = el('input', { placeholder: 'Username', value: me?.username || '', maxLength: 20, required: true, autocapitalize: 'none' });
  const hint = el('div', { className: 'status' });
  const display = el('input', { placeholder: 'Display name', value: me?.display_name || '', maxLength: 50, required: true });
  const bio = el('textarea', { placeholder: 'Bio', value: me?.bio || '', maxLength: 160 });
  const photo = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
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
  const form = el('form', {}, el('label', {}, 'Profile photo', photo), name, hint, display, bio, save);
  form.onsubmit = e => {
    e.preventDefault();
    act(save, async () => {
      if (!/^[a-z0-9_]{3,20}$/.test(name.value)) return say('Check your username.');
      const row = { id: uid, username: name.value, display_name: display.value.trim(), bio: bio.value.trim() };
      if (photo.files[0]) row.avatar_path = await upload(photo.files[0]);
      check(await db.from('profiles').upsert(row));
      await loadMe(); say('Profile saved.'); go('profile');
    });
  };
  return el('details', { open: !me }, el('summary', { textContent: me ? 'Edit profile' : 'Set up your profile' }), form);
}

async function profile(id = uid) {
  const own = id === uid;
  const p = check(await db.from('profiles').select('*').eq('id', id).maybeSingle());
  const logout = own && btn('Log out', () => act(logout, async () => check(await db.auth.signOut())), 'logout-button');
  if (!p) return [el('h2', { textContent: 'Your profile' }), editor(), logout];
  const count = col => db.from('follows').select('*', { count: 'exact', head: true }).eq(col, id);
  const [a, b, mine, rows] = await Promise.all([count('followee_id'), count('follower_id'),
    db.from('follows').select('followee_id').eq('follower_id', uid).eq('followee_id', id).then(check),
    posts().eq('user_id', id).then(check)]);
  check(a); check(b);
  const urls = await sign([p.avatar_path, ...rows.map(r => r.media_path)]);
  let followers = a.count;
  const stat = (n, label) => el('div', {}, el('b', { textContent: n }), el('small', { textContent: label }));
  const fans = stat(followers, 'followers');
  const open = el('div');
  const grid = el('div', { className: 'grid' }, ...rows.map(r => el('button', { type: 'button', onclick: () => { open.replaceChildren(card(r, urls)); open.scrollIntoView({ behavior: 'smooth' }); } },
    media(r, urls, false) || el('span', { textContent: r.body.slice(0, 80) }))));
  return [el('header', { className: 'phead' }, face(p, urls, 'avatar big'), stat(rows.length === 30 ? '30+' : rows.length, 'posts'), fans, stat(b.count, 'following')),
    el('h2', { textContent: p.display_name }), el('small', { textContent: '@' + p.username }), el('p', { textContent: p.bio }),
    own ? editor() : followButton(id, mine.length > 0, d => fans.firstChild.textContent = followers += d),
    grid, !rows.length && el('p', { textContent: 'No posts yet.' }), open, logout, own && installCard()];
}

const inbox = async () => [el('h2', { textContent: 'Inbox' }), el('p', { textContent: 'Private messages are the next update. They are not available yet.' })];
const views = { home, explore, profile, inbox };

async function go(name, arg) {
  const mine = ++run, view = $('view');
  view.replaceChildren(el('p', { textContent: 'Loading…' }));
  window.scrollTo(0, 0);
  document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav.toLowerCase() === name));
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
  db = client; uid = user.id; me = null;
  document.querySelectorAll('[data-nav]').forEach(b => b.onclick = async () => {
    const to = b.dataset.nav.toLowerCase();
    if (to === 'create') { await go('home'); $('composer')?.querySelector('textarea').focus(); }
    else go(to);
  });
  $('profileButton').onclick = () => go('profile');
  $('search').onkeydown = e => { if (e.key === 'Enter') go('explore', e.target.value); };
  try { await loadMe(); } catch (e) { say('Could not load your profile.'); }
  go('home');
}
export function stop() { uid = me = null; run++; $('view')?.replaceChildren(); }
