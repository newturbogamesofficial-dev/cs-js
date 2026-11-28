import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { Store } from './store.js';
import {
  RANKS, MODES, ITEMS, QUESTS, ROUND_TIME, TEAM_SIZE, LOBBY_MAX,
  DAMAGE, RESPAWN_MS, SPAWNS,
} from './config.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = process.env.PORT || 3000;

const store = new Store(path.join(ROOT, 'data.json'));
const db = store.data;

const sessions = new Map(); // token -> userId
const online = new Map();   // userId -> ws
const lobbies = new Map();  // lobbyId -> lobby
let lobbySeq = 1;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

// ---------- HTTP: раздача клиента из public/
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (e, data) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

// ---------- Утилиты
const err = msg => { throw new Error(msg); };
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const inc = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };
const hashPass = (pass, salt) => crypto.scryptSync(pass, salt, 64).toString('hex');
const rankOf = xp => RANKS.reduce((r, x) => (xp >= x.xp ? x : r), RANKS[0]);
const nextXpOf = xp => { const i = RANKS.indexOf(rankOf(xp)); return RANKS[i + 1]?.xp ?? null; };
const addXp = (u, n) => { u.xp += n; };
const addItem = (u, item) => inc(u.inv, item);
const removeItem = (u, item) => { if (--u.inv[item] <= 0) delete u.inv[item]; };

// ---------- Аккаунты
function register({ login, password, nick }) {
  login = String(login || '').toLowerCase();
  nick = String(nick || '').trim();
  if (!/^[a-z0-9_]{3,16}$/.test(login)) err('Логин: 3–16 символов, латиница, цифры, _');
  if (String(password || '').length < 6) err('Пароль минимум 6 символов');
  if (nick.length < 2 || nick.length > 16) err('Ник: 2–16 символов');
  if (Object.values(db.users).some(u => u.login === login)) err('Логин занят');

  const id = String(db.nextId++);
  const salt = crypto.randomBytes(16).toString('hex');
  db.users[id] = {
    id, login, nick, salt, hash: hashPass(password, salt),
    xp: 0, coins: 100, inv: {}, friends: [], incoming: [], claimed: [],
    stats: { kills: 0, kills_tdm: 0, wins: 0, matches: 0 },
    nickChangedAt: 0,
  };
  store.save();
  return db.users[id];
}

function profileOf(u) {
  return {
    id: u.id,
    nick: u.nick,
    rank: rankOf(u.xp).name,
    xp: u.xp,
    nextXp: nextXpOf(u.xp),
    coins: u.coins,
    inv: u.inv,
    equipped: u.equipped || null,
    stats: u.stats,
    quests: QUESTS.map(q => ({
      id: q.id,
      progress: Math.min(u.stats[q.stat] || 0, q.goal),
      claimed: u.claimed.includes(q.id),
    })),
    friends: u.friends.map(id => ({ id, nick: db.users[id]?.nick || '?', online: online.has(id) })),
    incoming: u.incoming.map(id => ({ id, nick: db.users[id]?.nick || '?' })),
    listings: db.listings.map(l => ({ ...l, sellerNick: db.users[l.seller]?.nick || '?' })),
  };
}

function notify(id) {
  const ws = online.get(id);
  if (ws) send(ws, { type: 'profile', profile: profileOf(db.users[id]) });
}

function loginWs(ws, u, token = crypto.randomUUID()) {
  sessions.set(token, u.id);
  ws.user = u;
  online.set(u.id, ws);
  send(ws, { type: 'auth_ok', token });
  notify(u.id);
  for (const f of u.friends) notify(f);
}

// ---------- Лобби
const genCode = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const countTeam = (l, t) => [...l.members.values()].filter(m => m.team === t).length;

function lobbyView(l) {
  return {
    id: l.id,
    code: l.code,
    name: l.name,
    host: l.host,
    playing: !!l.game,
    members: [...l.members.values()].map(m => ({
      id: m.user.id, nick: m.user.nick, team: m.team, ready: m.ready,
    })),
  };
}

function pushLobby(l) {
  for (const m of l.members.values()) send(m.ws, { type: 'lobby', lobby: lobbyView(l) });
}

function publicLobbies() {
  return [...lobbies.values()]
    .filter(l => !l.game && l.members.size < LOBBY_MAX)
    .map(l => ({
      id: l.id,
      name: l.name,
      count: l.members.size,
      host: db.users[l.host]?.nick || '?',
    }));
}

function sendLobbyList(ws) {
  send(ws, { type: 'lobby_list', lobbies: publicLobbies() });
}

function joinLobby(ws, l) {
  const u = ws.user;
  if (l.members.has(u.id)) return;
  if (l.members.size >= LOBBY_MAX) err('Лобби заполнено');
  const team = countTeam(l, 'A') <= countTeam(l, 'B') ? 'A' : 'B';
  l.members.set(u.id, { user: u, ws, team, ready: false });
  ws.lobby = l;
  pushLobby(l);
}

function leaveLobby(ws) {
  const l = ws.lobby;
  if (!l || !ws.user) return;
  // если игрок был в матче, убираем его из матча
  if (l.game) removeFromGame(l, ws.user.id);
  l.members.delete(ws.user.id);
  ws.lobby = null;
  send(ws, { type: 'lobby', lobby: null });
  if (l.members.size === 0) { lobbies.delete(l.id); return; }
  if (l.host === ws.user.id) l.host = [...l.members.keys()][0];
  pushLobby(l);
}

// ---------- Матч внутри лобби
function startGame(l) {
  l.game = { players: new Map(), endsAt: Date.now() + ROUND_TIME * 1000 };
  for (const m of l.members.values()) {
    m.ready = false;
    const p = {
      id: m.user.id, nick: m.user.nick, team: m.team, user: m.user, ws: m.ws,
      x: 0, y: 0, z: 0, ry: 0, hp: 100, alive: true,
      kills: 0, deaths: 0, respawnAt: 0, lastShot: 0,
    };
    l.game.players.set(p.id, p);
    respawn(p);
    send(m.ws, { type: 'match', mode: l.mode || 'tdm', endsAt: l.game.endsAt, spawn: { x: p.x, y: p.y, z: p.z } });
  }
  pushLobby(l);
}

function removeFromGame(l, userId) {
  const p = l.game?.players.get(userId);
  if (!p) return;
  l.game.players.delete(userId);
  send(p.ws, { type: 'match_end' });
  if (l.game.players.size === 0) l.game = null;
}

function respawn(p) {
  const pool = SPAWNS[p.team] || SPAWNS.A;
  const s = pool[Math.floor(Math.random() * pool.length)];
  Object.assign(p, { x: s.x, y: s.y, z: s.z, hp: 100, alive: true });
  send(p.ws, { type: 'respawn', pos: s });
}

function broadcastGame(l, msg) {
  if (!l.game) return;
  for (const p of l.game.players.values()) send(p.ws, msg);
}

function damage(l, from, to) {
  send(from.ws, { type: 'hitmark' });
  send(to.ws, { type: 'hit' });
  to.hp -= DAMAGE;
  if (to.hp > 0) return;

  to.alive = false;
  to.hp = 0;
  to.deaths++;
  to.respawnAt = Date.now() + RESPAWN_MS;
  from.kills++;
  inc(from.user.stats, 'kills');
  inc(from.user.stats, 'kills_tdm');
  addXp(from.user, 10);
  const skin = from.user.equipped ? ITEMS[from.user.equipped] : null;
  broadcastGame(l, {
    type: 'kill',
    killer: from.nick,
    killerTeam: from.team,
    victim: to.nick,
  });
  // Экран убийства видит только жертва
  send(to.ws, {
    type: 'killcam',
    killer: { nick: from.nick, team: from.team, skin: skin?.color ?? null, skinName: skin?.name ?? null },
    duration: RESPAWN_MS,
  });
  notify(from.user.id);
  store.save();
}

function endRound(l) {
  const list = [...l.game.players.values()];
  const score = { A: 0, B: 0 };
  for (const p of list) score[p.team] += p.kills;
  const best = Math.max(score.A, score.B);
  const winningTeam = best === 0 ? null : (score.A === best ? 'A' : 'B');
  const winners = list.filter(p => p.team === winningTeam);

  for (const p of list) {
    inc(p.user.stats, 'matches');
    addXp(p.user, 30 + p.kills * 10);
    if (winners.includes(p)) {
      inc(p.user.stats, 'wins');
      addXp(p.user, 100);
    }
    notify(p.user.id);
  }
  broadcastGame(l, {
    type: 'round_end',
    score,
    winningTeam,
    winners: winners.map(p => p.nick),
  });
  for (const p of list) send(p.ws, { type: 'match_end' });
  l.game = null;
  store.save();
  pushLobby(l);
}

// ---------- Обработка сообщений
function handle(ws, m) {
  if (m.type === 'register') return loginWs(ws, register(m));

  if (m.type === 'login') {
    const login = String(m.login || '').toLowerCase();
    const u = Object.values(db.users).find(x => x.login === login);
    if (!u || hashPass(String(m.password || ''), u.salt) !== u.hash) err('Неверный логин или пароль');
    return loginWs(ws, u);
  }

  if (m.type === 'resume') {
    const u = db.users[sessions.get(m.token)];
    if (!u) err('Сессия истекла, войдите снова');
    return loginWs(ws, u, m.token);
  }

  const u = ws.user;
  if (!u) err('Не авторизован');

  switch (m.type) {
    case 'nick': {
      const nick = String(m.nick || '').trim();
      if (nick.length < 2 || nick.length > 16) err('Ник: 2–16 символов');
      if (Date.now() - u.nickChangedAt < 24 * 3600e3) err('Ник можно менять раз в 24 часа');
      u.nick = nick;
      u.nickChangedAt = Date.now();
      store.save();
      break;
    }

    case 'friend_request': {
      const target = db.users[String(m.id)];
      if (!target) err('Игрок с таким ID не найден');
      if (target.id === u.id) err('Нельзя добавить себя');
      if (u.friends.includes(target.id)) err('Уже в друзьях');
      if (!target.incoming.includes(u.id)) target.incoming.push(u.id);
      store.save();
      notify(target.id);
      break;
    }

    case 'friend_accept': {
      const from = String(m.id);
      if (!u.incoming.includes(from)) err('Нет такой заявки');
      u.incoming = u.incoming.filter(x => x !== from);
      if (!u.friends.includes(from)) u.friends.push(from);
      const f = db.users[from];
      if (f && !f.friends.includes(u.id)) f.friends.push(u.id);
      store.save();
      notify(from);
      break;
    }

    case 'friend_decline':
      u.incoming = u.incoming.filter(x => x !== String(m.id));
      store.save();
      break;

    case 'friend_remove': {
      const id = String(m.id);
      u.friends = u.friends.filter(x => x !== id);
      const f = db.users[id];
      if (f) f.friends = f.friends.filter(x => x !== u.id);
      store.save();
      notify(id);
      break;
    }

    case 'equip': {
      const item = m.item || null;
      if (item && (!ITEMS[item] || !u.inv[item])) err('Предмета нет в инвентаре');
      u.equipped = item;
      store.save();
      break;
    }

    case 'shop_buy': {
      const it = ITEMS[m.item];
      if (!it) err('Такого предмета нет');
      if (u.coins < it.price) err('Недостаточно монет');
      u.coins -= it.price;
      addItem(u, m.item);
      store.save();
      break;
    }

    case 'market_list': {
      const price = Math.floor(Number(m.price));
      if (!ITEMS[m.item]) err('Такого предмета нет');
      if (!(price > 0 && price < 1e7)) err('Некорректная цена');
      if (!u.inv[m.item]) err('Предмета нет в инвентаре');
      removeItem(u, m.item);
      db.listings.push({ id: crypto.randomUUID(), seller: u.id, item: m.item, price });
      store.save();
      break;
    }

    case 'market_cancel': {
      const l = db.listings.find(x => x.id === m.listing && x.seller === u.id);
      if (!l) err('Лот не найден');
      db.listings = db.listings.filter(x => x !== l);
      addItem(u, l.item);
      store.save();
      break;
    }

    case 'market_buy': {
      const l = db.listings.find(x => x.id === m.listing);
      if (!l) err('Лот уже продан');
      if (l.seller === u.id) err('Это ваш лот');
      if (u.coins < l.price) err('Недостаточно монет');
      db.listings = db.listings.filter(x => x !== l);
      u.coins -= l.price;
      const seller = db.users[l.seller];
      if (seller) { seller.coins += l.price; notify(seller.id); }
      addItem(u, l.item);
      store.save();
      break;
    }

    case 'quest_claim': {
      const q = QUESTS.find(x => x.id === m.quest);
      if (!q) err('Квест не найден');
      if ((u.stats[q.stat] || 0) < q.goal) err('Квест ещё не выполнен');
      if (u.claimed.includes(q.id)) err('Награда уже получена');
      u.claimed.push(q.id);
      u.coins += q.reward;
      addXp(u, q.reward);
      store.save();
      break;
    }

    // ----- лобби
    case 'lobby_create': {
      if (ws.lobby) err('Вы уже в лобби');
      const name = String(m.name || '').trim().slice(0, 24) || `Лобби ${lobbySeq}`;
      const l = { id: lobbySeq++, code: genCode(), name, host: u.id, mode: 'tdm', members: new Map(), game: null };
      lobbies.set(l.id, l);
      joinLobby(ws, l);
      break;
    }

    case 'lobby_join': {
      if (ws.lobby) err('Вы уже в лобби');
      const code = String(m.code || '').trim().toUpperCase();
      const l = m.id !== undefined
        ? lobbies.get(Number(m.id))
        : [...lobbies.values()].find(x => x.code === code);
      if (!l) err('Лобби не найдено');
      if (l.game) err('Матч уже идёт');
      joinLobby(ws, l);
      break;
    }

    case 'lobby_list':
      sendLobbyList(ws);
      break;

    case 'lobby_leave':
      leaveLobby(ws);
      break;

    case 'lobby_team': {
      const l = ws.lobby;
      if (!l || l.game) err('Нельзя сменить команду сейчас');
      const mem = l.members.get(u.id);
      if (!mem || (m.team !== 'A' && m.team !== 'B')) err('Некорректная команда');
      if (mem.team === m.team) break;
      if (countTeam(l, m.team) >= TEAM_SIZE) err('Команда заполнена');
      mem.team = m.team;
      mem.ready = false;
      pushLobby(l);
      break;
    }

    case 'lobby_ready': {
      const l = ws.lobby;
      if (!l || l.game) break;
      const mem = l.members.get(u.id);
      if (mem) mem.ready = !!m.ready;
      pushLobby(l);
      break;
    }

    case 'lobby_start': {
      const l = ws.lobby;
      if (!l) err('Вы не в лобби');
      if (l.host !== u.id) err('Запускать матч может только хост');
      if (l.game) err('Матч уже идёт');
      if (countTeam(l, 'A') < 1 || countTeam(l, 'B') < 1) err('В каждой команде нужен хотя бы один игрок');
      if ([...l.members.values()].some(x => !x.ready)) err('Не все игроки готовы');
      startGame(l);
      break;
    }

    case 'leave_game': {
      const l = ws.lobby;
      if (l?.game) removeFromGame(l, u.id);
      break;
    }

    // ----- матч
    case 'state': {
      const p = ws.lobby?.game?.players.get(u.id);
      if (!p || !p.alive) break;
      if (![m.x, m.y, m.z, m.ry].every(Number.isFinite)) break;
      Object.assign(p, { x: m.x, y: m.y, z: m.z, ry: m.ry });
      break;
    }

    case 'shoot': {
      const l = ws.lobby;
      const me = l?.game?.players.get(u.id);
      const now = Date.now();
      if (!me || !me.alive || now - me.lastShot < 90) break;
      me.lastShot = now;

      const t = l.game.players.get(String(m.target));
      if (!t || !t.alive || t === me || t.team === me.team) break;

      const o = m.origin, d = m.dir;
      if (![o?.x, o?.y, o?.z, d?.x, d?.y, d?.z].every(Number.isFinite)) break;
      // Стрелять можно только почти из своей позиции (камера ~1.7 м над ногами)
      if (Math.hypot(o.x - me.x, o.y - me.y - 1.7, o.z - me.z) > 2.5) break;

      // Цель должна быть в узком конусе взгляда
      const tx = t.x - o.x, ty = t.y + 1 - o.y, tz = t.z - o.z;
      const dist = Math.hypot(tx, ty, tz);
      const dl = Math.hypot(d.x, d.y, d.z) || 1;
      const cos = (tx * d.x + ty * d.y + tz * d.z) / (dist * dl);
      if (dist > 150 || cos < 0.97) break;

      damage(l, me, t);
      break;
    }

    default:
      err('Неизвестная команда');
  }
}

const QUIET = new Set(['state', 'shoot']); // не требуют обновления профиля

wss.on('connection', ws => {
  ws.user = null;
  ws.lobby = null;
  send(ws, { type: 'config', config: { ranks: RANKS, modes: MODES, items: ITEMS, quests: QUESTS, teamSize: TEAM_SIZE, lobbyMax: LOBBY_MAX } });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    try {
      handle(ws, m);
      if (ws.user && !QUIET.has(m.type)) notify(ws.user.id);
    } catch (e) {
      send(ws, { type: 'error', msg: e.message });
    }
  });

  ws.on('close', () => {
    leaveLobby(ws);
    if (ws.user) {
      if (online.get(ws.user.id) === ws) online.delete(ws.user.id);
      for (const f of ws.user.friends) notify(f);
    }
  });
});

// ---------- Игровой цикл: 20 тиков в секунду
setInterval(() => {
  const now = Date.now();
  for (const l of lobbies.values()) {
    if (!l.game) continue;
    if (now >= l.game.endsAt) { endRound(l); continue; }
    for (const p of l.game.players.values()) {
      if (!p.alive && now >= p.respawnAt) respawn(p);
    }
    broadcastGame(l, {
      type: 'snap',
      endsAt: l.game.endsAt,
      players: [...l.game.players.values()].map(p => ({
        id: p.id, nick: p.nick, team: p.team,
        x: p.x, y: p.y, z: p.z, ry: p.ry,
        hp: p.hp, alive: p.alive, kills: p.kills, deaths: p.deaths,
      })),
    });
  }
}, 50);

server.listen(PORT, () => {
  console.log(`CS.js запущен: http://localhost:${PORT}`);
});
