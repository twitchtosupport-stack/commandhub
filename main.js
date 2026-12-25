const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const tmi = require('tmi.js');

let file, db = { clientId: '', accounts: [], channels: [], commands: [] };
const clients = new Map(), status = {}, cooldown = new Map();
let pending = '';
const save = () => fs.writeFileSync(file, JSON.stringify(db));

async function post(url, body) {
  const r = await fetch('https://id.twitch.tv/oauth2/' + url, { method: 'POST', body: new URLSearchParams(body) });
  return { ok: r.ok, ...(await r.json()) };
}

async function disconnect(login) {
  const c = clients.get(login);
  clients.delete(login);
  if (c) await c.disconnect().catch(() => {});
}

async function connect(acc) {
  await disconnect(acc.login);
  status[acc.login] = 'جارٍ الاتصال';
  const t = await post('token', { client_id: db.clientId, grant_type: 'refresh_token', refresh_token: acc.refresh });
  if (!t.ok) { status[acc.login] = 'سجّل الدخول من جديد: ' + t.message; return; }
  acc.refresh = t.refresh_token; save();
  const c = new tmi.Client({
    identity: { username: acc.login, password: 'oauth:' + t.access_token },
    channels: [...db.channels], connection: { reconnect: false, secure: true }
  });
  c.on('connected', () => status[acc.login] = 'متصل');
  c.on('disconnected', () => {
    if (clients.get(acc.login) !== c) return;
    status[acc.login] = 'انقطع، تتم إعادة المحاولة';
    setTimeout(() => clients.get(acc.login) === c && safeConnect(acc), 10000);
  });
  c.on('message', (channel, tags, message, self) => {
    if (self) return;
    if (db.accounts.some(a => a.login === tags.username)) return;
    const word = message.trim().split(/\s+/)[0].toLowerCase();
    const cmd = db.commands.find(x => x.trigger === word);
    const key = acc.login + channel + word;
    if (!cmd || Date.now() - (cooldown.get(key) || 0) < 5000) return;
    cooldown.set(key, Date.now());
    c.say(channel, cmd.response.replaceAll('{user}', tags['display-name'] || tags.username)).catch(() => {});
  });
  clients.set(acc.login, c);
  await c.connect();
}
const busy = new Set();
function safeConnect(acc) {
  if (busy.has(acc)) return;
  busy.add(acc);
  connect(acc).catch(async e => {
    await disconnect(acc.login);
    status[acc.login] = 'تعذر الاتصال: ' + (e.message || e);
    setTimeout(() => db.accounts.includes(acc) && safeConnect(acc), 30000);
  }).finally(() => busy.delete(acc));
}

async function login() {
  const scopes = 'chat:read chat:edit';
  const d = await post('device', { client_id: db.clientId, scopes });
  if (!d.ok) throw new Error('تأكد من Client ID');
  const code = pending = d.device_code;
  shell.openExternal(d.verification_uri);
  const end = Date.now() + d.expires_in * 1000;
  (async () => {
    while (pending === code && Date.now() < end) {
      await new Promise(r => setTimeout(r, (d.interval || 5) * 1000));
      try {
        const t = await post('token', { client_id: db.clientId, scopes, device_code: code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
        if (!t.ok) continue;
        const me = await (await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: 'OAuth ' + t.access_token } })).json();
        db.accounts = db.accounts.filter(a => a.login !== me.login);
        const acc = { login: me.login, refresh: t.refresh_token };
        db.accounts.push(acc); save(); safeConnect(acc);
        return;
      } catch {}
    }
  })();
  return d.user_code;
}

const actions = {
  state: () => ({ clientId: db.clientId, channels: db.channels, commands: db.commands, accounts: db.accounts.map(a => ({ login: a.login, status: status[a.login] })) }),
  clientId: v => { db.clientId = v.trim(); },
  login,
  logout: async v => { db.accounts = db.accounts.filter(a => a.login !== v); await disconnect(v); },
  addChannel: v => {
    const n = v.trim().toLowerCase().replace(/^#/, '');
    if (!n || db.channels.includes(n)) return;
    db.channels.push(n);
    clients.forEach(c => c.join(n).catch(() => {}));
  },
  delChannel: v => { db.channels = db.channels.filter(c => c !== v); clients.forEach(c => c.part(v).catch(() => {})); },
  addCommand: ({ trigger, response }) => {
    const t = trigger.trim().toLowerCase();
    if (!t || !response.trim()) return;
    db.commands = db.commands.filter(c => c.trigger !== t);
    db.commands.push({ trigger: t, response: response.trim() });
  },
  delCommand: v => { db.commands = db.commands.filter(c => c.trigger !== v); }
};

app.whenReady().then(() => {
  file = path.join(app.getPath('userData'), 'data.json');
  try { db = JSON.parse(fs.readFileSync(file)); } catch {}
  ipcMain.handle('hub', async (_e, a, d) => { const r = await actions[a](d); if (a !== 'state') save(); return r; });
  const w = new BrowserWindow({ width: 800, height: 750, autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  w.loadFile('index.html');
  db.accounts.forEach(safeConnect);
});
app.on('window-all-closed', () => app.quit());
