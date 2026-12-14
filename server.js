'use strict';

// Zona Royale — servidor público multiplayer
// Compatível com os eventos existentes do cliente: room-list, room-create,
// room-join, room-leave, room-start, movimento e matchmaking-join.

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const createAdminApi = require('./admin-api');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling'],
  allowEIO3: false,
  pingInterval: 20000,
  pingTimeout: 25000,
  maxHttpBufferSize: 1e5,
  connectTimeout: 20000
});

const PORT = Number(process.env.PORT) || 3000;
const REGION = process.env.SERVER_REGION || 'Brasil';
const MAX_ROOMS = 500;
const rooms = new Map();
const playerRoom = new Map();
const playerState = new Map();
const waiting = new Set();
const rate = new Map();

// Central Administrativa (mesma origem do servidor para proteger o cookie de sessão).
app.use('/admin', express.static(path.join(__dirname, 'admin'), { index: 'index.html' }));
createAdminApi({ app, io, rooms, waiting, playerRoom, playerState });

app.get('/', (_req, res) => res.json({
  name: 'Zona Royale — Servidor Público', status: 'online', region: REGION,
  platform: 'Android e navegadores compatíveis', publicAccess: true,
  rooms: rooms.size, players: io.engine.clientsCount
}));
app.get('/health', (_req, res) => res.json({
  ok: true, status: 'online', region: REGION,
  rooms: rooms.size, players: io.engine.clientsCount,
  waiting: waiting.size, uptime: Math.floor(process.uptime())
}));
app.get('/api/servers', (_req, res) => res.json({
  servers: [{ id: 'zr-public-01', name: 'Zona Royale — Brasil', region: REGION,
    status: 'online', public: true, platforms: ['Android', 'Web'],
    players: io.engine.clientsCount, rooms: [...rooms.values()].filter(r => !r.private && !r.started).length }]
}));
app.get('/api/rooms', (_req, res) => res.json(publicRooms()));

function cleanName(v) { return String(v || 'Jogador').trim().replace(/[<>]/g, '').slice(0, 20) || 'Jogador'; }
function cleanText(v, max = 40) { return String(v || '').trim().replace(/[<>]/g, '').slice(0, max); }
function clamp(v, min, max) { v = Number(v); return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : 0; }
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id;
  do { id = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join(''); }
  while (rooms.has(id));
  return id;
}
function appearanceOf(data) {
  data = data || {};
  return {
    skin: cleanText(data.skin || data.characterSkin || data.avatar, 80),
    avatar: cleanText(data.avatar, 300),
    weaponSkin: cleanText(data.weaponSkin, 80)
  };
}
function publicRoom(r) {
  return {
    id: r.id, roomId: r.id, name: r.name, capacity: r.capacity,
    bots: r.bots, mode: r.mode, private: r.private,
    host: r.host, hostId: r.hostId, players: r.members.length,
    members: r.members.map(m => m.name),
    memberDetails: r.members.map(m => ({ id: m.id, name: m.name, ...m.appearance })),
    started: !!r.started
  };
}
function publicRooms() {
  return [...rooms.values()].filter(r => !r.private && !r.started).map(publicRoom);
}
function broadcastRoom(r) {
  io.to(r.id).emit('room-update', publicRoom(r));
  listRoomsAll();
}
function listRooms(socket) { socket.emit('room-list', publicRooms()); }
function listRoomsAll() { io.emit('room-list', publicRooms()); }
function roomError(socket, message) { socket.emit('room-error', { message }); }
function playerSnapshot(id) {
  const s = playerState.get(id) || {};
  return { id, nm: cleanName(s.nm), x: clamp(s.x, -10000, 10000),
    y: clamp(s.y, -10000, 10000), z: clamp(s.z, -1000, 1000),
    a: clamp(s.a, -1000, 1000), al: s.al ? 1 : 0, dn: !!s.dn,
    skin: s.skin || '', avatar: s.avatar || '', weaponSkin: s.weaponSkin || '' };
}
function clearCountdown(r) {
  if (r && r.countdown) { clearTimeout(r.countdown); r.countdown = null; }
}
function leaveRoom(socket, notify = true) {
  const id = playerRoom.get(socket.id);
  if (!id) return;
  const r = rooms.get(id);
  playerRoom.delete(socket.id);
  socket.leave(id);
  if (r) {
    r.members = r.members.filter(m => m.id !== socket.id);
    if (!r.members.length) {
      clearCountdown(r);
      rooms.delete(id);
    } else {
      if (r.hostId === socket.id) {
        r.hostId = r.members[0].id;
        r.host = r.members[0].name;
      }
      if (r.countdown && r.members.length < 2) {
        clearCountdown(r);
        io.to(id).emit('room-countdown-cancelled');
      }
      io.to(id).emit('jogador-saiu', socket.id);
      broadcastRoom(r);
    }
  }
  if (notify) socket.emit('room-left');
}
function attachPlayerToRoom(socket, r, name, appearance) {
  r.members.push({ id: socket.id, name, appearance });
  playerRoom.set(socket.id, r.id);
  playerState.set(socket.id, { nm: name, ...appearance });
  socket.join(r.id);
}
function beginMatch(r) {
  if (!r || r.started || r.members.length < 1) return;
  r.countdown = null;
  r.started = true;
  const players = r.members.map(m => playerSnapshot(m.id));
  io.to(r.id).emit('match-start', { matchId: r.id, bots: r.bots, players });
  listRoomsAll();
}
function allowed(socket, event, limit = 30, windowMs = 10000) {
  const key = `${socket.id}:${event}`;
  const now = Date.now();
  const entry = rate.get(key) || { start: now, count: 0 };
  if (now - entry.start > windowMs) { entry.start = now; entry.count = 0; }
  entry.count++;
  rate.set(key, entry);
  return entry.count <= limit;
}

io.on('connection', socket => {
  socket.emit('server-ready', { ok: true, name: 'Zona Royale', public: true, region: REGION, platform: 'Android/Web' });

  socket.on('room-list', () => listRooms(socket));
  socket.on('room-create', data => {
    if (!allowed(socket, 'room-create', 5)) return roomError(socket, 'Aguarde antes de criar outra sala.');
    if (rooms.size >= MAX_ROOMS) return roomError(socket, 'O servidor está cheio. Tente novamente em instantes.');
    if (playerRoom.has(socket.id)) leaveRoom(socket, false);
    data = data || {};
    const capacity = Math.max(2, Math.min(60, Number(data.capacity) || 4));
    const bots = Math.max(0, Math.min(capacity - 1, Number(data.bots) || 0));
    const id = makeCode();
    const host = cleanName(data.playerName || data.namePlayer);
    const r = {
      id, name: cleanText(data.name, 28) || `Sala de ${host}`,
      capacity, bots, mode: ['solo', 'duo', 'squad'].includes(data.mode) ? data.mode : 'squad',
      // Salas são públicas por padrão. Só ficam privadas quando solicitado explicitamente.
      private: data.private === true, password: cleanText(data.password, 24),
      host, hostId: socket.id, members: [], started: false, countdown: null,
      createdAt: Date.now()
    };
    attachPlayerToRoom(socket, r, host, appearanceOf(data));
    rooms.set(id, r);
    socket.emit('room-created', publicRoom(r));
    broadcastRoom(r);
  });

  socket.on('room-join', data => {
    if (!allowed(socket, 'room-join', 15)) return roomError(socket, 'Muitas tentativas. Aguarde um instante.');
    data = data || {};
    const id = String(data.roomId || data.id || '').trim().toUpperCase();
    const r = rooms.get(id);
    if (!r) return roomError(socket, 'Sala não encontrada. Confira o código.');
    if (r.started) return roomError(socket, 'Essa partida já começou.');
    if (r.members.length + r.bots >= r.capacity) return roomError(socket, 'Sala cheia.');
    if (r.private && r.password !== String(data.password || '')) return roomError(socket, 'Senha incorreta.');
    if (playerRoom.has(socket.id)) leaveRoom(socket, false);
    const name = cleanName(data.playerName || data.namePlayer);
    attachPlayerToRoom(socket, r, name, appearanceOf(data));
    socket.emit('room-joined', publicRoom(r));
    broadcastRoom(r);
  });

  socket.on('room-leave', () => leaveRoom(socket));
  socket.on('room-start', () => {
    const id = playerRoom.get(socket.id), r = id && rooms.get(id);
    if (!r) return roomError(socket, 'Você não está em uma sala.');
    if (r.hostId !== socket.id) return roomError(socket, 'Somente o líder pode iniciar a partida.');
    if (r.started || r.countdown) return;
    io.to(r.id).emit('room-countdown', { seconds: 20 });
    r.countdown = setTimeout(() => beginMatch(r), 20000);
  });

  socket.on('movimento', data => {
    if (!data || typeof data !== 'object' || !allowed(socket, 'movimento', 40)) return;
    const old = playerState.get(socket.id) || {};
    const state = {
      nm: cleanName(data.nm || old.nm),
      x: clamp(data.x, -10000, 10000), y: clamp(data.y, -10000, 10000),
      z: clamp(data.z, -1000, 1000), a: clamp(data.a, -1000, 1000),
      al: data.al ? 1 : 0, dn: !!data.dn,
      skin: old.skin || '', avatar: old.avatar || '', weaponSkin: old.weaponSkin || ''
    };
    playerState.set(socket.id, state);
    const id = playerRoom.get(socket.id);
    if (id) socket.to(id).emit('movimento-jogador', { id: socket.id, ...state });
    else socket.broadcast.emit('movimento-jogador', { id: socket.id, ...state });
  });

  socket.on('matchmaking-join', data => {
    if (!allowed(socket, 'matchmaking-join', 5)) return roomError(socket, 'Aguarde antes de procurar outra partida.');
    if (playerRoom.has(socket.id)) leaveRoom(socket, false);
    data = data || {};
    playerState.set(socket.id, { nm: cleanName(data.playerName), ...appearanceOf(data) });
    waiting.add(socket.id);
    socket.emit('matchmaking-status', { players: waiting.size, searching: true });
    const otherId = [...waiting].find(id => id !== socket.id && io.sockets.sockets.has(id));
    if (!otherId) return;
    waiting.delete(otherId);
    waiting.delete(socket.id);
    const otherSocket = io.sockets.sockets.get(otherId);
    if (!otherSocket) return;
    const matchId = makeCode();
    const members = [otherId, socket.id].map(id => {
      const s = io.sockets.sockets.get(id);
      const state = playerState.get(id) || {};
      return { id, name: cleanName(state.nm), appearance: appearanceOf(state) };
    });
    const r = { id: matchId, name: 'Partida rápida', capacity: 2, bots: 0,
      mode: 'duo', private: true, password: '', host: members[0].name,
      hostId: otherId, members, started: true, countdown: null, createdAt: Date.now() };
    rooms.set(matchId, r);
    for (const id of [otherId, socket.id]) {
      const s = io.sockets.sockets.get(id);
      playerRoom.set(id, matchId);
      s.join(matchId);
    }
    const players = members.map(m => playerSnapshot(m.id));
    io.to(matchId).emit('match-start', { matchId, bots: 0, players });
    listRoomsAll();
  });
  socket.on('matchmaking-cancel', () => {
    waiting.delete(socket.id);
    socket.emit('matchmaking-status', { players: waiting.size, searching: false, cancelled: true });
  });

  socket.on('disconnect', () => {
    waiting.delete(socket.id);
    leaveRoom(socket, false);
    playerState.delete(socket.id);
    for (const key of rate.keys()) if (key.startsWith(`${socket.id}:`)) rate.delete(key);
    socket.broadcast.emit('jogador-saiu', socket.id);
    listRoomsAll();
  });
});

// Remove salas vazias/antigas para manter a instância saudável.
setInterval(() => {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const [id, r] of rooms) {
    if (!r.members.length || (r.started && r.createdAt < cutoff)) rooms.delete(id);
  }
  listRoomsAll();
}, 5 * 60 * 1000).unref();

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Zona Royale public multiplayer listening on ${PORT} (${REGION})`);
});
