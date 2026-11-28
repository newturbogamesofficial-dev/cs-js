import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';

// ---------- Утилиты DOM
const $ = id => document.getElementById(id);
const mk = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const hd = t => mk('h3', { textContent: t });
const txt = (t, cls = 'muted') => mk('p', { textContent: t, className: cls });
const row = (...kids) => mk('div', { className: 'row' }, ...kids);
const card = (...kids) => mk('div', { className: 'card' }, ...kids);
const btn = (t, fn, cls = '') => mk('button', { textContent: t, onclick: fn, className: cls });
const inp = (ph, val = '', type = 'text') => mk('input', { placeholder: ph, value: val, type, className: 'grow' });
const swatch = color => mk('span', { className: 'swatch', style: `background:${color || '#6b7280'}` });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function toast(t) {
  const d = mk('div', { className: 'toast', textContent: t });
  $('toasts').append(d);
  setTimeout(() => d.remove(), 3000);
}

function feed(t, team) {
  const d = mk('div', { className: `feed-item ${team ? 'team-' + team.toLowerCase() : ''}`, textContent: t });
  $('feed').append(d);
  setTimeout(() => d.remove(), 4000);
}

// ---------- Состояние
let ws = null;
let config = null;
let profile = null;
let lobby = null;
let lobbyList = [];
let lastResult = null;     // итоги последнего раунда
let killcam = null;        // данные экрана убийства
let token = localStorage.getItem('token');
let resuming = false;
let authMode = 'login';
let tab = 'play';

let inMatch = false;
let mine = null;
let lastSnap = null;
let scoreOpen = false;
const others = new Map();

let ammo = 30;
let reloading = false;

// ---------- Сеть
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}`);
  ws.onopen = () => {
    if (token) {
      resuming = true;
      send({ type: 'resume', token });
    }
  };
  ws.onmessage = e => handle(JSON.parse(e.data));
  ws.onclose = () => {
    inMatch = false;
    setTimeout(connect, 2000);
  };
}

const send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

function handle(m) {
  switch (m.type) {
    case 'config':
      config = m.config;
      break;

    case 'auth_ok':
      token = m.token;
      localStorage.setItem('token', token);
      resuming = false;
      showMenu();
      break;

    case 'profile':
      resuming = false;
      profile = m.profile;
      if (!inMatch) renderMenu();
      break;

    case 'lobby':
      lobby = m.lobby;
      if (!inMatch) renderMenu();
      break;

    case 'lobby_list':
      lobbyList = m.lobbies;
      if (!inMatch) renderMenu();
      break;

    case 'error':
      if (resuming || !profile) {
        localStorage.removeItem('token');
        token = null;
        resuming = false;
        show('auth');
        $('auth-err').textContent = m.msg;
      } else {
        toast(m.msg);
      }
      break;

    case 'match':
      startMatch(m);
      break;

    case 'match_end':
      endMatch();
      break;

    case 'snap':
      onSnap(m);
      break;

    case 'respawn':
      killcam = null;
      placeAt(m.pos);
      ammo = 30;
      reloading = false;
      break;

    case 'killcam':
      killcam = { ...m, until: Date.now() + m.duration };
      break;

    case 'kill':
      feed(`${m.killer} → ${m.victim}`, m.killerTeam);
      break;

    case 'round_end':
      lastResult = m;
      feed(m.winningTeam ? `Раунд: команда ${m.winningTeam} (${m.score.A} : ${m.score.B})` : `Раунд: ничья (${m.score.A} : ${m.score.B})`);
      break;

    case 'hit':
      $('hit').classList.add('on');
      setTimeout(() => $('hit').classList.remove('on'), 120);
      break;

    case 'hitmark':
      $('crosshair').classList.add('hm');
      setTimeout(() => $('crosshair').classList.remove('hm'), 150);
      break;
  }
}

// ---------- Вход
function show(name) {
  for (const s of ['auth', 'menu']) $(s).classList.toggle('hidden', s !== name);
}

function showMenu() {
  show('menu');
  renderMenu();
  send({ type: 'lobby_list' });
}

function setAuthMode(m) {
  authMode = m;
  $('nick').classList.toggle('hidden', m === 'login');
  $('auth-btn').textContent = m === 'login' ? 'Войти' : 'Создать аккаунт';
  $('tab-login').classList.toggle('tabs-on', m === 'login');
  $('tab-reg').classList.toggle('tabs-on', m === 'reg');
}

$('tab-login').onclick = () => setAuthMode('login');
$('tab-reg').onclick = () => setAuthMode('reg');
$('auth-btn').onclick = () => {
  const login = $('login').value;
  const password = $('password').value;
  if (authMode === 'reg') send({ type: 'register', login, password, nick: $('nick').value });
  else send({ type: 'login', login, password });
};

// ---------- Меню
document.querySelectorAll('nav button').forEach(b => {
  b.onclick = () => {
    tab = b.dataset.tab;
    document.querySelectorAll('nav button').forEach(x => x.classList.toggle('tabs-on', x === b));
    if (tab === 'play') send({ type: 'lobby_list' });
    renderMenu();
  };
});

function renderMenu() {
  if (!profile || !config) return;
  $('me-nick').textContent = profile.nick;
  $('me-meta').textContent = `ID ${profile.id} · ${profile.rank} · ${profile.coins} монет`;
  $('me-xp').textContent = profile.nextXp ? `XP ${profile.xp} / ${profile.nextXp}` : `XP ${profile.xp} (максимум)`;
  const c = $('tab-content');
  c.replaceChildren();
  const tabs = { play: tabPlay, friends: tabFriends, market: tabMarket, shop: tabShop, inv: tabInv, quests: tabQuests, profile: tabProfile };
  tabs[tab](c);
}

// ---------- Вкладка «Играть»
function resultCard() {
  const r = lastResult;
  const name = r.winningTeam ? `Команда ${r.winningTeam} победила` : 'Ничья';
  return card(
    hd('Последний раунд'),
    mk('div', { className: 'big', textContent: `${name}` }),
    txt(`Счёт: ${r.score.A} : ${r.score.B}`),
  );
}

function tabPlay(c) {
  if (lastResult) c.append(resultCard());
  if (lobby) return renderLobby(c);

  const nameIn = inp('Название лобби');
  const codeIn = inp('Код лобби');
  c.append(
    card(
      hd('Создать лобби'),
      row(nameIn, btn('Создать', () => send({ type: 'lobby_create', name: nameIn.value }), 'primary')),
      txt('В лобби до 10 игроков: 5 на 5. Когда все готовы, хост запускает матч.'),
    ),
    card(
      hd('Войти по коду'),
      row(codeIn, btn('Войти', () => send({ type: 'lobby_join', code: codeIn.value }), 'primary')),
    ),
  );

  const list = card(row(mk('h3', { textContent: 'Открытые лобби' }), btn('Обновить', () => send({ type: 'lobby_list' }))));
  if (!lobbyList.length) list.append(txt('Открытых лобби нет. Создайте своё.'));
  for (const l of lobbyList) {
    list.append(row(
      mk('div', { className: 'grow' },
        mk('div', { textContent: l.name, style: 'font-weight:600' }),
        txt(`Хост: ${l.host} · игроков: ${l.count}/10`),
      ),
      btn('Войти', () => send({ type: 'lobby_join', id: l.id }), 'primary'),
    ));
  }
  c.append(list);
}

function renderLobby(c) {
  const me = lobby.members.find(m => m.id === profile.id);
  const isHost = lobby.host === profile.id;
  const teamA = lobby.members.filter(m => m.team === 'A');
  const teamB = lobby.members.filter(m => m.team === 'B');
  const allReady = lobby.members.length > 0 && lobby.members.every(m => m.ready);
  const canStart = isHost && allReady && teamA.length > 0 && teamB.length > 0;

  c.append(card(
    row(
      mk('div', { className: 'grow' },
        mk('div', { textContent: lobby.name, className: 'big' }),
        txt(`Код: ${lobby.code} · ${lobby.members.length}/10 · хост: ${lobby.members.find(m => m.id === lobby.host)?.nick || '?'}`),
      ),
      btn('Покинуть', () => send({ type: 'lobby_leave' }), 'danger'),
    ),
  ));

  const teams = mk('div', { className: 'grid2' });
  teams.append(teamCard('A', teamA, me));
  teams.append(teamCard('B', teamB, me));
  c.append(teams);

  c.append(card(
    row(
      btn(me?.ready ? 'Не готов' : 'Готов', () => send({ type: 'lobby_ready', ready: !me?.ready }), me?.ready ? '' : 'primary'),
      isHost
        ? btn('Начать матч', () => send({ type: 'lobby_start' }), 'primary')
        : txt('Матч запускает хост'),
    ),
    isHost && !canStart ? txt('Старт доступен, когда в каждой команде есть игрок и все готовы.') : txt(''),
  ));
}

function teamCard(team, members, me) {
  const cls = team === 'A' ? 'team-a' : 'team-b';
  const full = members.length >= 5;
  const isMine = me?.team === team;
  const box = card(row(mk('div', { textContent: `Команда ${team}`, className: `team-title ${cls} grow` }), txt(`${members.length}/5`)));
  for (const m of members) {
    box.append(mk('div', { className: 'player' },
      mk('span', { textContent: m.nick }),
      mk('span', { textContent: m.ready ? 'готов' : 'не готов', className: m.ready ? 'ready' : 'notready' }),
    ));
  }
  if (me && !isMine) box.append(btn(full ? 'Команда заполнена' : `Перейти в команду ${team}`, () => send({ type: 'lobby_team', team })));
  return box;
}

// ---------- Остальные вкладки
function tabFriends(c) {
  const idIn = inp('ID игрока');
  c.append(card(
    txt(`Ваш ID: ${profile.id}. Отправьте его другу, чтобы он мог вас добавить.`),
    row(idIn, btn('Отправить заявку', () => send({ type: 'friend_request', id: idIn.value.trim() }), 'primary')),
  ));

  const inc = card(hd('Заявки в друзья'));
  if (!profile.incoming.length) inc.append(txt('Заявок нет'));
  for (const r of profile.incoming) {
    inc.append(row(
      mk('span', { textContent: `${r.nick} (${r.id})`, className: 'grow' }),
      btn('Принять', () => send({ type: 'friend_accept', id: r.id }), 'primary'),
      btn('Отклонить', () => send({ type: 'friend_decline', id: r.id })),
    ));
  }
  c.append(inc);

  const fr = card(hd('Друзья'));
  if (!profile.friends.length) fr.append(txt('Друзей пока нет'));
  for (const f of profile.friends) {
    fr.append(row(
      mk('span', { textContent: `${f.nick} (${f.id})`, className: 'grow' }),
      txt(f.online ? '● онлайн' : '○ офлайн'),
      btn('Удалить', () => send({ type: 'friend_remove', id: f.id }), 'danger'),
    ));
  }
  c.append(fr);
}

function tabMarket(c) {
  const owned = Object.entries(profile.inv).filter(([, n]) => n > 0);
  const sell = card(hd('Выставить на продажу'));
  if (owned.length) {
    const itemSel = mk('select', {}, ...owned.map(([k, n]) => mk('option', { value: k, textContent: `${config.items[k].name} ×${n}` })));
    const priceIn = inp('Цена, монет', '', 'number');
    sell.append(row(itemSel, priceIn, btn('Выставить', () => send({ type: 'market_list', item: itemSel.value, price: priceIn.value }), 'primary')));
  } else {
    sell.append(txt('Инвентарь пуст'));
  }
  c.append(sell);

  const lots = card(hd('Лоты'));
  if (!profile.listings.length) lots.append(txt('Лотов нет'));
  for (const l of profile.listings) {
    const own = l.seller === profile.id;
    const it = config.items[l.item];
    lots.append(row(
      swatch(it.color),
      mk('span', { textContent: `${it.name} — ${l.price} монет (${l.sellerNick})`, className: 'grow' }),
      own
        ? btn('Снять', () => send({ type: 'market_cancel', listing: l.id }))
        : btn('Купить', () => send({ type: 'market_buy', listing: l.id }), 'primary'),
    ));
  }
  c.append(lots);
}

function tabShop(c) {
  c.append(card(txt(`Баланс: ${profile.coins} монет`, 'big')));
  const shop = card(hd('Магазин скинов'));
  for (const [k, it] of Object.entries(config.items)) {
    shop.append(row(
      swatch(it.color),
      mk('span', { textContent: `${it.name} — ${it.price} монет`, className: 'grow' }),
      btn('Купить', () => send({ type: 'shop_buy', item: k }), 'primary'),
    ));
  }
  c.append(shop);
}

function tabInv(c) {
  const entries = Object.entries(profile.inv).filter(([, n]) => n > 0);
  if (!entries.length) {
    c.append(card(txt('Инвентарь пуст. Купите предметы в магазине или на рынке.')));
    return;
  }
  const box = card(hd('Инвентарь'), txt('Надетый скин показывается на экране убийства у противников.'));
  for (const [k, n] of entries) {
    const eq = profile.equipped === k;
    const it = config.items[k];
    box.append(row(
      swatch(it.color),
      mk('span', { textContent: `${it.name} ×${n}`, className: 'grow' }),
      eq ? txt('надето', 'ready') : txt(''),
      btn(eq ? 'Снять' : 'Надеть', () => send({ type: 'equip', item: eq ? null : k }), eq ? '' : 'primary'),
    ));
  }
  c.append(box);
}

function tabQuests(c) {
  const box = card(hd('Квесты'));
  for (const q of profile.quests) {
    const cfg = config.quests.find(x => x.id === q.id);
    const done = q.progress >= cfg.goal;
    box.append(row(
      mk('span', { textContent: `${cfg.name} — ${q.progress}/${cfg.goal} · награда ${cfg.reward} монет`, className: 'grow' }),
      q.claimed ? txt('получено', 'ready')
        : done ? btn('Забрать', () => send({ type: 'quest_claim', quest: q.id }), 'primary')
        : txt('в процессе'),
    ));
  }
  c.append(box);
}

function tabProfile(c) {
  const nickIn = inp('Новый ник (раз в 24 часа)', profile.nick);
  c.append(card(
    hd('Профиль'),
    txt(`Ник: ${profile.nick}`),
    txt(`ID: ${profile.id}`),
    txt(`Звание: ${profile.rank} · XP ${profile.xp}${profile.nextXp ? ' / ' + profile.nextXp : ''}`),
    txt(`Раундов: ${profile.stats.matches || 0} · побед: ${profile.stats.wins || 0} · убийств: ${profile.stats.kills || 0}`),
    row(nickIn, btn('Сменить ник', () => send({ type: 'nick', nick: nickIn.value.trim() }), 'primary')),
    btn('Выйти из аккаунта', () => { localStorage.removeItem('token'); location.reload(); }, 'danger'),
  ));
}

// ---------- Three.js: рендер и карта
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.domElement.id = 'canvas';
renderer.domElement.style.display = 'none';
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9ec7e8);
scene.fog = new THREE.Fog(0x9ec7e8, 40, 120);
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 300);

scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.3));
const sun = new THREE.DirectionalLight(0xffffff, 1.1);
sun.position.set(20, 40, 10);
scene.add(sun);

const controls = new PointerLockControls(camera, renderer.domElement);

const BOXES = [
  { x: 0, z: -20, w: 40, h: 4, d: 1 }, { x: 0, z: 20, w: 40, h: 4, d: 1 },
  { x: -20, z: 0, w: 1, h: 4, d: 40 }, { x: 20, z: 0, w: 1, h: 4, d: 40 },
  { x: -6, z: -6, w: 3, h: 2, d: 3 }, { x: 6, z: 6, w: 3, h: 2, d: 3 },
  { x: 0, z: 0, w: 2, h: 1, d: 2 }, { x: 8, z: -8, w: 1, h: 3, d: 6 },
];

const wallMeshes = [];
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(40, 40),
  new THREE.MeshStandardMaterial({ color: 0x6b7a4b }),
);
ground.rotation.x = -Math.PI / 2;
scene.add(ground);

for (const b of BOXES) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(b.w, b.h, b.d),
    new THREE.MeshStandardMaterial({ color: b.h >= 4 ? 0x8a8f99 : 0xaa7744 }),
  );
  mesh.position.set(b.x, b.h / 2, b.z);
  scene.add(mesh);
  wallMeshes.push(mesh);
}

// ---------- Игрок: физика и управление
const P = { radius: 0.4, height: 1.7, speed: 6, jump: 8, gravity: -24, vy: 0 };
let onGround = false;
const keys = {};
const fwd = new THREE.Vector3();
const right = new THREE.Vector3();
const move = new THREE.Vector3();

function groundAt(x, z) {
  let g = 0;
  for (const b of BOXES) {
    if (Math.abs(x - b.x) < b.w / 2 && Math.abs(z - b.z) < b.d / 2) g = Math.max(g, b.h);
  }
  return g;
}

// Выталкивает камеру из коробок, если ноги ниже верха коробки
function pushOut(pos) {
  const feet = pos.y - P.height;
  for (const b of BOXES) {
    if (feet >= b.h - 0.01) continue;
    const minX = b.x - b.w / 2 - P.radius, maxX = b.x + b.w / 2 + P.radius;
    const minZ = b.z - b.d / 2 - P.radius, maxZ = b.z + b.d / 2 + P.radius;
    if (pos.x <= minX || pos.x >= maxX || pos.z <= minZ || pos.z >= maxZ) continue;
    const dMinX = pos.x - minX, dMaxX = maxX - pos.x;
    const dMinZ = pos.z - minZ, dMaxZ = maxZ - pos.z;
    const m = Math.min(dMinX, dMaxX, dMinZ, dMaxZ);
    if (m === dMinX) pos.x = minX;
    else if (m === dMaxX) pos.x = maxX;
    else if (m === dMinZ) pos.z = minZ;
    else pos.z = maxZ;
  }
}

function updatePlayer(dt) {
  camera.getWorldDirection(fwd);
  fwd.y = 0;
  if (fwd.lengthSq() < 1e-6) return;
  fwd.normalize();
  right.crossVectors(fwd, camera.up).normalize();

  move.set(0, 0, 0);
  if (keys.KeyW) move.add(fwd);
  if (keys.KeyS) move.sub(fwd);
  if (keys.KeyD) move.add(right);
  if (keys.KeyA) move.sub(right);
  if (move.lengthSq() > 0) move.normalize().multiplyScalar(P.speed * dt);

  camera.position.x += move.x;
  camera.position.z += move.z;
  pushOut(camera.position);
  camera.position.x = THREE.MathUtils.clamp(camera.position.x, -19.5, 19.5);
  camera.position.z = THREE.MathUtils.clamp(camera.position.z, -19.5, 19.5);

  if (keys.Space && onGround) {
    P.vy = P.jump;
    onGround = false;
  }
  P.vy += P.gravity * dt;
  camera.position.y += P.vy * dt;

  const floor = groundAt(camera.position.x, camera.position.z) + P.height;
  if (camera.position.y <= floor) {
    camera.position.y = floor;
    P.vy = 0;
    onGround = true;
  } else {
    onGround = false;
  }
}

function placeAt(pos) {
  camera.position.set(pos.x, pos.y + P.height, pos.z);
  P.vy = 0;
  onGround = false;
}

const isTyping = e => ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName);

addEventListener('keydown', e => {
  if (isTyping(e)) return; // в полях ввода не перехватываем клавиши
  keys[e.code] = true;
  if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
  if (e.code === 'KeyR') reload();
  if (e.code === 'Tab') scoreOpen = true;
});
addEventListener('keyup', e => {
  keys[e.code] = false;
  if (e.code === 'Tab') scoreOpen = false;
});
addEventListener('mousedown', e => {
  if (e.button === 0 && inMatch && controls.isLocked) shoot();
});

function reload() {
  if (reloading || ammo === 30 || !inMatch) return;
  reloading = true;
  setTimeout(() => { ammo = 30; reloading = false; }, 1500);
}

// ---------- Стрельба: клиент находит цель лучом, сервер проверяет попадание
const raycaster = new THREE.Raycaster();

function shoot() {
  if (!mine?.alive || reloading) return;
  if (ammo <= 0) return reload();
  ammo--;

  const origin = camera.position.clone();
  const dir = camera.getWorldDirection(new THREE.Vector3());
  raycaster.set(origin, dir);

  const wall = raycaster.intersectObjects(wallMeshes, false)[0];
  const figures = [...others.values()]
    .filter(o => o.group.visible)
    .flatMap(o => o.group.children);
  const hit = raycaster.intersectObjects(figures, false)[0];

  if (hit && (!wall || hit.distance < wall.distance)) {
    send({
      type: 'shoot',
      target: hit.object.userData.id,
      origin: { x: origin.x, y: origin.y, z: origin.z },
      dir: { x: dir.x, y: dir.y, z: dir.z },
    });
  }
}

// ---------- Другие игроки
function makeFigure(p) {
  const group = new THREE.Group();
  const color = p.team === 'B' ? 0x3b82f6 : 0xef4444;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.7, 1.4, 0.5),
    new THREE.MeshStandardMaterial({ color }),
  );
  body.position.y = 0.9;
  body.userData.id = p.id;
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.4, 0.4),
    new THREE.MeshStandardMaterial({ color: 0xffd7b0 }),
  );
  head.position.y = 1.7;
  head.userData.id = p.id;
  group.add(body, head);
  return { group };
}

function clearOthers() {
  for (const o of others.values()) scene.remove(o.group);
  others.clear();
}

function onSnap(m) {
  lastSnap = m;
  const seen = new Set();
  for (const p of m.players) {
    if (p.id === profile.id) { mine = p; continue; }
    seen.add(p.id);
    let o = others.get(p.id);
    if (!o) {
      o = makeFigure(p);
      others.set(p.id, o);
      scene.add(o.group);
    }
    o.group.visible = p.alive;
    o.group.position.set(p.x, p.y, p.z);
    o.group.rotation.y = p.ry;
  }
  for (const [id, o] of others) {
    if (!seen.has(id)) {
      scene.remove(o.group);
      others.delete(id);
    }
  }
}

// Отправка своей позиции на сервер 20 раз в секунду
setInterval(() => {
  if (!inMatch || !mine?.alive) return;
  const ry = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ').y;
  send({ type: 'state', x: camera.position.x, y: camera.position.y - P.height, z: camera.position.z, ry });
}, 50);

// ---------- Матч
function startMatch(m) {
  inMatch = true;
  mine = null;
  lastSnap = null;
  killcam = null;
  ammo = 30;
  reloading = false;
  clearOthers();
  show(null);
  $('hud').classList.remove('hidden');
  renderer.domElement.style.display = 'block';
  camera.quaternion.identity();
  placeAt(m.spawn);
  $('pause').classList.remove('hidden');
}

function endMatch() {
  inMatch = false;
  controls.unlock();
  renderer.domElement.style.display = 'none';
  $('hud').classList.add('hidden');
  $('pause').classList.add('hidden');
  $('killcam').classList.add('hidden');
  clearOthers();
  mine = null;
  lastSnap = null;
  killcam = null;
  show('menu');
  renderMenu();
}

controls.addEventListener('lock', () => $('pause').classList.add('hidden'));
controls.addEventListener('unlock', () => { if (inMatch) $('pause').classList.remove('hidden'); });
$('resume').onclick = () => controls.lock();
$('exit').onclick = () => send({ type: 'leave_game' });

// ---------- HUD
const teamKills = t => lastSnap.players.filter(p => p.team === t).reduce((s, p) => s + p.kills, 0);

function updateScore() {
  const table = $('score');
  if (!scoreOpen || !lastSnap) { table.classList.add('hidden'); return; }
  table.classList.remove('hidden');
  const sections = ['A', 'B'].map(t => {
    const head = `<tr class="th"><th colspan="4" class="team-${t.toLowerCase()}">Команда ${t}</th></tr>`;
    const body = lastSnap.players.filter(p => p.team === t).map(p =>
      `<tr><td>${esc(p.nick)}${p.id === profile.id ? ' (вы)' : ''}</td><td>${p.kills}</td><td>${p.deaths}</td><td>${p.alive ? p.hp : '✖'}</td></tr>`
    ).join('');
    return head + body;
  }).join('');
  table.innerHTML = `<tr><th>Игрок</th><th>K</th><th>D</th><th>HP</th></tr>${sections}`;
}

function updateHud() {
  const hp = mine ? mine.hp : 100;
  $('hp').textContent = hp;
  $('hp-bar').style.width = `${hp}%`;
  $('ammo').textContent = reloading ? 'Перезарядка…' : `${ammo} / 30`;
  if (lastSnap) {
    const s = Math.max(0, Math.ceil((lastSnap.endsAt - Date.now()) / 1000));
    $('timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    $('score-a').textContent = `A ${teamKills('A')}`;
    $('score-b').textContent = `${teamKills('B')} B`;
  }
  updateScore();
}

function updateKillcam() {
  const el = $('killcam');
  if (!killcam || !mine || mine.alive) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const k = killcam.killer;
  $('kc-killer').textContent = k.nick;
  $('kc-team').textContent = k.team ? `Команда ${k.team}` : '';
  $('kc-weapon').textContent = k.skinName || 'Стандартное оружие';
  $('kc-swatch').style.background = k.skin || '#6b7280';
  const left = Math.max(0, Math.ceil((killcam.until - Date.now()) / 1000));
  $('kc-timer').textContent = `Возрождение через ${left} с`;
}

// ---------- Главный цикл
const clock = new THREE.Clock();
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!inMatch) return;
  if (controls.isLocked && mine?.alive) updatePlayer(dt);
  updateHud();
  updateKillcam();
  renderer.render(scene, camera);
}
loop();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

setAuthMode('login');
connect();
