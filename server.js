// Death to Fascism — multiplayer server (Socket.IO)
// Relay + authoritative-ish combat: position/look sync, shot events with server
// raycast against player hitboxes, HP/death/respawn, grenades, doors, chat.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 10000;
const MAX_PLAYERS = parseInt(process.env.MAX_PLAYERS || '16', 10);

const app = http.createServer((req, res) => {
  try {
    let url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/') url = '/index.html';
    const file = path.join(__dirname, 'public', url);
    if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404'); }
      const ext = path.extname(file).toLowerCase();
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wav': 'audio/wav', '.png': 'image/png', '.json': 'application/json' };
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  } catch (e) { res.writeHead(500); res.end(); }
});

const io = new Server(app, { cors: { origin: '*' }, transports: ['websocket', 'polling'] });

// ---- rooms state ----
const rooms = new Map(); // roomName -> {players:Map, doors:{}, mbOpen:bool, props:Map}
function getRoom(name) {
  if (!rooms.has(name)) rooms.set(name, { players: new Map(), doors: {}, mbOpen: false, props: new Map(), shotSeq: 0 });
  return rooms.get(name);
}
function roomOf(socket) { return socket.data.room ? rooms.get(socket.data.room) : null; }
function publicPlayer(p) {
  return {
    id: p.id, name: p.name, color: p.color,
    x: p.x, y: p.y, z: p.z, vx: p.vx, vz: p.vz, yaw: p.yaw, pitch: p.pitch,
    hp: p.hp, alive: p.alive, crouch: p.crouch, sprint: p.sprint, aim: p.aim,
    wi: p.wi, armed: p.armed, knife: p.knife, speed: p.speed, ts: p.ts
  };
}
function broadcastPlayers(roomName) {
  const room = rooms.get(roomName); if (!room) return;
  const list = [...room.players.values()].map(publicPlayer);
  io.to(roomName).emit('players', list);
}

// ray vs sphere (player hitbox): returns t or null
function raySphere(o, d, c, r) {
  const ox = c.x - o.x, oy = c.y - o.y, oz = c.z - o.z;
  const tca = ox * d.x + oy * d.y + oz * d.z;
  if (tca < 0) return null;
  const d2 = ox * ox + oy * oy + oz * oz - tca * tca;
  if (d2 > r * r) return null;
  return tca - Math.sqrt(r * r - d2);
}
function norm(v) { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; }

io.on('connection', (socket) => {
  socket.data.room = null; socket.data.pid = null;

  socket.on('join', (data = {}) => {
    const roomName = String(data.room || 'default').slice(0, 32) || 'default';
    const name = String(data.name || 'Боец').slice(0, 24) || 'Боец';
    const room = getRoom(roomName);
    if (room.players.size >= MAX_PLAYERS) { socket.emit('full', { max: MAX_PLAYERS }); return; }
    if (socket.data.room && rooms.get(socket.data.room)) {
      const old = rooms.get(socket.data.room);
      old.players.delete(socket.id);
      socket.leave(socket.data.room);
      broadcastPlayers(socket.data.room);
    }
    socket.join(roomName);
    socket.data.room = roomName;
    const colors = [0xc0392b, 0x2e86c1, 0x27ae60, 0xf39c12, 0x8e44ad, 0xe67e22, 0x16a085, 0xd35400, 0x2980b9, 0x7d6608, 0x943126, 0x1a5276, 0x145a32, 0x6c3483, 0x935116, 0x117a65];
    const used = new Set([...room.players.values()].map(p => p.color));
    const color = colors.find(c => !used.has(c)) || colors[(Math.random() * colors.length) | 0];
    const spawnPoints = [[-5, 0, -3.5], [2, 0, 12], [8, 0, 8], [-8, 0, 10], [0, 0, 20], [12, 0, 16], [-12, 0, 18], [5, 0, -8]];
    const sp = spawnPoints[room.players.size % spawnPoints.length];
    const p = {
      id: socket.id, name, color,
      x: sp[0], y: sp[1], z: sp[2], vx: 0, vz: 0, vy: 0,
      yaw: Math.PI / 2, pitch: 0,
      hp: 100, alive: true, crouch: 0, sprint: false, aim: false,
      wi: 0, armed: false, knife: false, speed: 0,
      ts: Date.now(), lastShot: 0, lastPosAt: Date.now()
    };
    room.players.set(socket.id, p);
    socket.data.pid = socket.id;
    socket.emit('welcome', {
      id: socket.id, room: roomName, spawn: { x: sp[0], y: sp[1], z: sp[2], yaw: Math.PI / 2 },
      players: [...room.players.values()].map(publicPlayer),
      doors: room.doors, mbOpen: room.mbOpen, maxPlayers: MAX_PLAYERS
    });
    io.to(roomName).emit('playerJoined', publicPlayer(p));
    broadcastPlayers(roomName);
  });

  socket.on('state', (s) => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p) return;
    if (typeof s.x === 'number') p.x = s.x;
    if (typeof s.y === 'number') p.y = s.y;
    if (typeof s.z === 'number') p.z = s.z;
    if (typeof s.vx === 'number') p.vx = s.vx;
    if (typeof s.vz === 'number') p.vz = s.vz;
    if (typeof s.yaw === 'number') p.yaw = s.yaw;
    if (typeof s.pitch === 'number') p.pitch = s.pitch;
    if (typeof s.crouch === 'number') p.crouch = s.crouch;
    p.sprint = !!s.sprint; p.aim = !!s.aim;
    if (typeof s.wi === 'number') p.wi = s.wi;
    p.armed = !!s.armed; p.knife = !!s.knife;
    p.speed = Math.hypot(p.vx, p.vz);
    p.ts = Date.now();
    socket.to(socket.data.room).emit('playerState', publicPlayer(p));
  });

  socket.on('shoot', (d) => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p || !p.alive) return;
    const now = Date.now();
    const rpm = [600, 230, 75, 800, 320, 900][p.wi] || 600;
    const minInterval = Math.max(30, 60000 / rpm * 0.55);
    if (now - p.lastShot < minInterval) return;
    p.lastShot = now;
    const origin = d && d.o ? { x: +d.o.x || 0, y: +d.o.y || 0, z: +d.o.z || 0 } : { x: p.x, y: p.y + 1.6, z: p.z };
    const dir = d && d.d ? norm({ x: +d.d.x || 0, y: +d.d.y || 0, z: +d.d.z || 1 }) : { x: 0, y: 0, z: -1 };
    const dmgBase = [34, 85, 15, 22, 48, 26][p.wi] || 30;
    const pel = d && d.pel ? Math.min(12, d.pel | 0) : 1;
    const spread = d && typeof d.sp === 'number' ? d.sp : 0.014;
    const shots = [];
    let anyHit = null;
    for (let k = 0; k < pel; k++) {
      let dd = { x: dir.x + (Math.random() - .5) * 2 * spread, y: dir.y + (Math.random() - .5) * 2 * spread, z: dir.z + (Math.random() - .5) * 2 * spread };
      dd = norm(dd);
      // find nearest player hit (skip self), head sphere + body sphere
      let best = null, bestT = 180, bestHead = false;
      for (const q of room.players.values()) {
        if (q.id === p.id || !q.alive) continue;
        const headC = { x: q.x, y: q.y + 1.62 - 0.7 * (q.crouch || 0), z: q.z };
        const bodyC = { x: q.x, y: q.y + 0.95 - 0.35 * (q.crouch || 0), z: q.z };
        const th = raySphere(origin, dd, headC, 0.34);
        const tb = raySphere(origin, dd, bodyC, 0.62);
        if (th !== null && th < bestT && th > 0.3) { bestT = th; best = q; bestHead = true; }
        if (tb !== null && tb < bestT && tb > 0.3) { bestT = tb; best = q; bestHead = false; }
      }
      const end = { x: origin.x + dd.x * (best ? bestT : 120), y: origin.y + dd.y * (best ? bestT : 120), z: origin.z + dd.z * (best ? bestT : 120) };
      shots.push({ from: origin, to: end, hitId: best ? best.id : null, head: bestHead });
      if (best && !anyHit) anyHit = { target: best, head: bestHead };
    }
    // apply damage once per pellet hit aggregated: apply per hit pellet but cap
    let totalDmg = 0, victim = null, wasHead = false;
    for (const sh of shots) {
      if (!sh.hitId) continue;
      const v = room.players.get(sh.hitId); if (!v || !v.alive) continue;
      const dmg = dmgBase * (sh.head ? 2.5 : 1);
      totalDmg += dmg; victim = v; wasHead = sh.head;
    }
    if (victim && totalDmg > 0) {
      victim.hp -= totalDmg;
      const died = victim.hp <= 0;
      if (died) { victim.hp = 0; victim.alive = false; }
      io.to(socket.data.room).emit('damage', { victimId: victim.id, attackerId: p.id, attackerName: p.name, victimName: victim.name, dmg: Math.round(totalDmg), head: wasHead, hp: Math.max(0, Math.round(victim.hp)), died });
      if (died) io.to(socket.data.room).emit('killfeed', { killer: p.name, victim: victim.name, killerId: p.id, victimId: victim.id, head: wasHead });
      broadcastPlayers(socket.data.room);
    }
    socket.to(socket.data.room).emit('shot', { by: p.id, byName: p.name, wi: p.wi, shots, origin, dir });
    socket.emit('shotAck', { shots });
  });

  socket.on('reloadStart', () => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p) return;
    socket.to(socket.data.room).emit('playerReload', { id: p.id, wi: p.wi });
  });

  socket.on('weaponSwap', (d) => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p) return;
    if (typeof d.wi === 'number') p.wi = d.wi;
    socket.to(socket.data.room).emit('playerSwap', { id: p.id, wi: p.wi, armed: p.armed, knife: p.knife });
  });

  socket.on('grenade', (d) => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p || !p.alive) return;
    socket.to(socket.data.room).emit('grenadeThrow', { by: p.id, byName: p.name, o: d.o, v: d.v });
  });

  socket.on('explosion', (d) => {
    const room = roomOf(socket); if (!room) return;
    const c = d.c || { x: 0, y: 0, z: 0 }, r = d.r || 9, dmg = d.dmg || 120;
    // damage players in radius (server-side)
    for (const q of room.players.values()) {
      if (!q.alive) continue;
      const dx = q.x - c.x, dy = (q.y + 0.9) - (c.y || 0), dz = q.z - c.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < r) {
        const f = 1 - dist / r;
        const dd = Math.round(dmg * f * 0.9);
        if (dd > 0) {
          q.hp -= dd;
          const died = q.hp <= 0;
          if (died) { q.hp = 0; q.alive = false; }
          io.to(socket.data.room).emit('damage', { victimId: q.id, attackerId: socket.id, attackerName: (room.players.get(socket.id) || {}).name || '?', victimName: q.name, dmg: dd, head: false, hp: Math.max(0, Math.round(q.hp)), died, explosion: true });
          if (died) io.to(socket.data.room).emit('killfeed', { killer: (room.players.get(socket.id) || {}).name || '?', victim: q.name, killerId: socket.id, victimId: q.id, head: false, explosion: true });
        }
      }
    }
    socket.to(socket.data.room).emit('explosionFx', { c, r, by: socket.id });
    broadcastPlayers(socket.data.room);
  });

  socket.on('slash', () => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p || !p.alive) return;
    socket.to(socket.data.room).emit('playerSlash', { id: p.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw });
    // melee hit check
    for (const q of room.players.values()) {
      if (q.id === p.id || !q.alive) continue;
      const dx = q.x - p.x, dz = q.z - p.z, dist = Math.hypot(dx, dz);
      const fw = { x: -Math.sin(p.yaw), z: -Math.cos(p.yaw) };
      // game yaw: forward is (-sin yaw, -cos yaw) approx; use dot check loosely
      const dot = dist > 0.01 ? (dx * fw.x + dz * fw.z) / dist : 0;
      if (dist < 2.3 && dot > 0.2) {
        q.hp -= 45;
        const died = q.hp <= 0;
        if (died) { q.hp = 0; q.alive = false; }
        io.to(socket.data.room).emit('damage', { victimId: q.id, attackerId: p.id, attackerName: p.name, victimName: q.name, dmg: 45, head: false, hp: Math.max(0, Math.round(q.hp)), died, melee: true });
        if (died) io.to(socket.data.room).emit('killfeed', { killer: p.name, victim: q.name, killerId: p.id, victimId: q.id, head: false, melee: true });
        broadcastPlayers(socket.data.room);
      }
    }
  });

  socket.on('respawn', () => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p) return;
    const spawnPoints = [[-5, 0, -3.5], [2, 0, 12], [8, 0, 8], [-8, 0, 10], [0, 0, 20], [12, 0, 16], [-12, 0, 18], [5, 0, -8], [20, 0, 24], [-20, 0, 24]];
    const sp = spawnPoints[(Math.random() * spawnPoints.length) | 0];
    p.x = sp[0]; p.y = sp[1]; p.z = sp[2]; p.vx = 0; p.vz = 0; p.vy = 0;
    p.hp = 100; p.alive = true; p.yaw = Math.PI / 2; p.pitch = 0;
    socket.emit('respawned', { x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: 100 });
    io.to(socket.data.room).emit('playerRespawned', publicPlayer(p));
    broadcastPlayers(socket.data.room);
  });

  socket.on('door', (d) => {
    const room = roomOf(socket); if (!room) return;
    const idx = d.idx, tg = d.tg;
    room.doors[idx] = tg;
    socket.to(socket.data.room).emit('doorSync', { idx, tg, by: socket.id });
  });
  socket.on('mailbox', () => {
    const room = roomOf(socket); if (!room) return;
    room.mbOpen = true;
    socket.to(socket.data.room).emit('mailboxSync', { by: socket.id });
  });
  socket.on('chat', (d) => {
    const room = roomOf(socket); if (!room) return;
    const p = room.players.get(socket.id); if (!p) return;
    const text = String((d && d.text) || '').slice(0, 200);
    if (!text.trim()) return;
    io.to(socket.data.room).emit('chatMsg', { id: p.id, name: p.name, color: p.color, text, ts: Date.now() });
  });
  socket.on('ping', (cb) => { if (typeof cb === 'function') cb(Date.now()); });

  socket.on('disconnect', () => {
    const roomName = socket.data.room;
    if (roomName && rooms.get(roomName)) {
      const room = rooms.get(roomName);
      const p = room.players.get(socket.id);
      room.players.delete(socket.id);
      io.to(roomName).emit('playerLeft', { id: socket.id, name: p ? p.name : '?' });
      broadcastPlayers(roomName);
      if (room.players.size === 0) rooms.delete(roomName);
    }
  });
});

app.listen(PORT, () => console.log(`Death to Fascism MP server on :${PORT}`));
