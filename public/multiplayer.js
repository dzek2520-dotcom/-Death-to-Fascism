// ===== МУЛЬТИПЛЕЕР (поверх одиночной игры) =====
// Синхронизация: позиция, скорость, yaw/pitch (куда смотрит), присед/бег/прицел,
// оружие, выстрелы (серверный рейкаст по игрокам), гранаты/взрывы, двери, чат, HP/смерть/респавн.
(() => {
  const $ = id => document.getElementById(id);
  const SHOT_SND = ['gunshot_ak','gunshot_pistol','gunshot_shotgun','gunshot_mp5','gunshot_luger','gunshot_ppsh'];
  const TIP_Z = [0.95, 0.42, 0.95, 0.65, 0.42, 0.8];

  const MP = window.MP = {
    active: false, connected: false, id: null, name: 'Боец', room: 'default',
    socket: null, remotes: new Map(), _playersCache: [],
    _suppressHurt: false, _suppressBoom: false, _dead: false, _lastSend: 0, _wantJoin: false,

    onLocalShoot(muzzle) {
      if (!MP.active || !MP.socket || !MP.connected) return;
      try {
        const d = cam.getWorldDirection(new T.Vector3());
        MP.socket.emit('shoot', {
          o: { x: muzzle.x, y: muzzle.y, z: muzzle.z },
          d: { x: d.x, y: d.y, z: d.z },
          wi: P.wi, pel: W[P.wi].pel, sp: W[P.wi].sp * (P.ad > .5 ? .35 : 1)
        });
      } catch (e) {}
    },
    onLocalReload() { if (MP.socket && MP.connected) MP.socket.emit('reloadStart', {}); },
    onLocalSwap(i) { if (MP.socket && MP.connected) MP.socket.emit('weaponSwap', { wi: i }); },
    onLocalSlash() { if (MP.socket && MP.connected) MP.socket.emit('slash', {}); },
    onLocalGrenadeThrow(gr) {
      if (!MP.socket || !MP.connected || !gr) return;
      MP.socket.emit('grenade', {
        o: { x: gr.m.position.x, y: gr.m.position.y, z: gr.m.position.z },
        v: { x: gr.v.x, y: gr.v.y, z: gr.v.z }
      });
    },
    onLocalBoom(c, r, dmg) {
      if (!MP.socket || !MP.connected) return;
      MP.socket.emit('explosion', { c: { x: c.x, y: c.y, z: c.z }, r: r || 9, dmg: dmg || 120 });
    },
    onLocalDoor(idx, tg) { if (MP.socket && MP.connected && idx >= 0) MP.socket.emit('door', { idx, tg }); },
    onLocalMailbox() { if (MP.socket && MP.connected) MP.socket.emit('mailbox', {}); },
    onRemoteGrenadeBoom(q, p) { /* взрыв пришлёт сервер (explosionFx) — здесь только убираем дубль */ },
    onLocalDeath() {
      if (MP._dead) return;
      MP._dead = true;
      const info = $('mpDeathInfo');
      if (info && !info.textContent) info.textContent = 'Возрождение — на улице у дома.';
      $('mpRespawn').classList.remove('hide');
      if (document.exitPointerLock) document.exitPointerLock();
    }
  };

  function status(t) { const e = $('mpStatus'); if (e) e.textContent = t; }

  function sendState() {
    if (!MP.socket || !MP.connected) return;
    try {
      MP.socket.emit('state', {
        x: P.p.x, y: P.p.y, z: P.p.z, vx: P.v.x, vy: P.v.y, vz: P.v.z,
        yaw: P.yaw, pitch: P.pitch, crouch: P.crh, sprint: !!P.spr, aim: P.ad > .5,
        wi: P.wi, armed: !!P.armed, knife: !!knifeOn && !P.armed, hp: P.hp
      });
    } catch (e) {}
  }
  MP._sendState = sendState;

  // ---------- модель удалённого игрока ----------
  function drawPlate(r) {
    const c = r.plateCanvas, g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = 'rgba(12,12,10,.62)';
    g.beginPath();
    if (g.roundRect) g.roundRect(4, 4, c.width - 8, c.height - 8, 14); else g.rect(4, 4, c.width - 8, c.height - 8);
    g.fill();
    g.strokeStyle = '#' + new T.Color(r.color).getHexString(); g.lineWidth = 4; g.stroke();
    g.fillStyle = '#fff'; g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(r.name.slice(0, 18), c.width / 2, 30);
    const bw = c.width - 48, bx = 24, by = c.height - 22;
    g.fillStyle = 'rgba(255,255,255,.25)'; g.fillRect(bx, by, bw, 10);
    const hp = Math.max(0, Math.min(100, r.hp));
    g.fillStyle = hp > 50 ? '#7ac74f' : hp > 25 ? '#f2b630' : '#e0463a';
    g.fillRect(bx, by, bw * hp / 100, 10);
    r.plateTex.needsUpdate = true;
  }

  function buildGun(r) {
    if (r.gun) { r.holder.remove(r.gun); r.gun = null; }
    const wi = r.wi || 0;
    let gun = null;
    if (wi === 1 || wi === 4) { gun = mkLuger(0); gun.scale.setScalar(1.25); }
    else if (wi === 2) gun = mkCombatGun('kar');
    else gun = mkCombatGun('ak');
    gun.rotation.y = Math.PI;
    gun.position.set(0, 0, 0.06);
    r.holder.add(gun);
    r.gun = gun;
    if (r.flash) r.flash.position.set(0, 0.03, TIP_Z[wi] || 0.7);
  }

  function createRemote(p) {
    if (MP.remotes.has(p.id)) return MP.remotes.get(p.id);
    const skin = [0xd6a47c, 0xe0b894, 0xc99a72, 0x9a6a48][(Math.random() * 4) | 0];
    const n = mkNPC(p.color, skin, 0, 0, { pants: 0x232a38 });
    const ni = npcs.indexOf(n); if (ni >= 0) npcs.splice(ni, 1); // не анимируем через animN — анимируем сами
    const g = n.g;
    const holder = new T.Group();
    holder.position.set(0.24, 1.38, 0.3);
    g.add(holder);
    const flash = new T.Mesh(new T.SphereGeometry(0.1, 8, 6),
      new T.MeshBasicMaterial({ color: 0xffc870, transparent: true, opacity: 0.95, depthWrite: false }));
    flash.visible = false;
    holder.add(flash);
    let knifeMesh = null;
    try {
      knifeMesh = mkKnife(0);
      knifeMesh.scale.setScalar(1.7);
      knifeMesh.rotation.y = Math.PI / 2;
      knifeMesh.position.set(0, -0.05, 0.25);
      knifeMesh.visible = false;
      holder.add(knifeMesh);
    } catch (e) {}
    // табличка с именем и HP
    const plateCanvas = document.createElement('canvas');
    plateCanvas.width = 256; plateCanvas.height = 80;
    const plateTex = new T.CanvasTexture(plateCanvas);
    const plate = new T.Sprite(new T.SpriteMaterial({ map: plateTex, transparent: true, depthTest: false }));
    plate.scale.set(1.7, 0.53, 1);
    plate.position.set(0, 2.12, 0);
    plate.renderOrder = 20;
    g.add(plate);
    const r = {
      id: p.id, name: p.name, color: p.color, n, g, holder, flash, knifeMesh, gun: null,
      plate, plateCanvas, plateTex, hp: p.hp != null ? p.hp : 100, alive: p.alive !== false,
      x: p.x || 0, y: p.y || 0, z: p.z || 0, tx: p.x || 0, ty: p.y || 0, tz: p.z || 0,
      yaw: p.yaw || 0, pitch: p.pitch || 0, tyaw: p.yaw || 0, tpitch: p.pitch || 0,
      vx: p.vx || 0, vz: p.vz || 0, speed: p.speed || 0,
      crouch: p.crouch || 0, sprint: !!p.sprint, aim: !!p.aim,
      wi: p.wi || 0, armed: !!p.armed, knife: !!p.knife,
      phase: Math.random() * 6, kick: 0, slashAt: 0, reloadAt: 0, deadT: 0
    };
    buildGun(r);
    drawPlate(r);
    g.position.set(r.x, r.y, r.z);
    g.rotation.y = r.yaw + Math.PI;
    scene.add(g);
    MP.remotes.set(r.id, r);
    return r;
  }

  function removeRemote(id) {
    const r = MP.remotes.get(id);
    if (!r) return;
    scene.remove(r.g);
    try { r.plateTex.dispose(); } catch (e) {}
    MP.remotes.delete(id);
  }

  function applyState(r, p, instant) {
    r.tx = p.x; r.ty = p.y; r.tz = p.z;
    r.tyaw = p.yaw; r.tpitch = p.pitch;
    r.vx = p.vx || 0; r.vz = p.vz || 0;
    r.speed = (p.speed != null) ? p.speed : Math.hypot(r.vx, r.vz);
    r.crouch = p.crouch || 0; r.sprint = !!p.sprint; r.aim = !!p.aim;
    if (p.wi !== undefined && p.wi !== r.wi) { r.wi = p.wi; buildGun(r); }
    r.armed = !!p.armed; r.knife = !!p.knife;
    if (p.hp != null && Math.abs(p.hp - r.hp) >= 1) { r.hp = p.hp; drawPlate(r); }
    if (p.alive !== undefined) r.alive = p.alive;
    if (instant) { r.x = r.tx; r.y = r.ty; r.z = r.tz; r.yaw = r.tyaw; r.pitch = r.tpitch; }
  }

  // ---------- UI: список игроков, киллфид, чат ----------
  function renderPlayers() {
    const el = $('mpPlayers');
    if (!el) return;
    const rows = [];
    rows.push(`<div><b>${MP.name || 'Вы'}</b> (вы) · ${MP._dead ? '💀' : Math.max(0, Math.round(P.hp))} HP</div>`);
    for (const r of MP.remotes.values())
      rows.push(`<div><span style="color:#${new T.Color(r.color).getHexString()}">●</span> ${r.name} · ${r.alive ? Math.max(0, Math.round(r.hp)) + ' HP' : '💀'}</div>`);
    el.innerHTML = rows.join('');
  }

  function killfeed(text) {
    const box = $('killfeed');
    if (!box) return;
    const d = document.createElement('div');
    d.textContent = text;
    box.prepend(d);
    setTimeout(() => { d.remove(); }, 5000);
    while (box.children.length > 4) box.lastChild.remove();
  }

  function addChat(name, text, color, system) {
    const log = $('mpChatLog');
    if (!log) return;
    const d = document.createElement('div');
    if (system) { d.style.color = '#9a927a'; d.textContent = text; }
    else {
      d.innerHTML = `<b style="color:#${color ? new T.Color(color).getHexString() : '#fff'}">${name}:</b> `;
      d.appendChild(document.createTextNode(text));
    }
    log.appendChild(d);
    while (log.children.length > 40) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  MP._addChat = addChat;

  function openChat() {
    const p = $('mpChat');
    p.classList.remove('hide');
    if (document.exitPointerLock) document.exitPointerLock();
    setTimeout(() => $('mpChatIn').focus(), 30);
  }
  function closeChat(relock) {
    $('mpChat').classList.add('hide');
    $('mpChatIn').blur();
    if (relock && !touch && MP.active && !MP._dead) {
      try { rd.domElement.requestPointerLock(); } catch (e) {}
    }
  }
  function sendChat() {
    const inp = $('mpChatIn');
    const text = inp.value.trim();
    if (text && MP.socket && MP.connected) MP.socket.emit('chat', { text });
    inp.value = '';
    closeChat(true);
  }

  // ---------- рендер удалённых выстрелов/гранат ----------
  function renderRemoteShot(data) {
    const by = MP.remotes.get(data.by);
    const wi = data.wi || 0;
    if (by) by.kick = 1;
    (data.shots || []).forEach(sh => {
      const a = new T.Vector3(sh.from.x, sh.from.y, sh.from.z);
      const b = new T.Vector3(sh.to.x, sh.to.y, sh.to.z);
      tracer(a, b, 0xffe0a0);
      if (sh.hitId) sparks(b, 0xaa1111, 5, 5);
    });
    if (data.origin) {
      const o = new T.Vector3(data.origin.x, data.origin.y, data.origin.z);
      play3D(SHOT_SND[wi] || 'gunshot', o, wi === 2 ? 1.2 : 0.85, 230, { reverb: 0.2 });
      mzL.position.copy(o);
      mzL.intensity = Math.max(mzL.intensity, 1.8);
    }
  }

  function spawnRemoteGrenade(d) {
    if (!d.o || !d.v) return;
    const mesh = mkGren(1.4);
    mesh.position.set(d.o.x, d.o.y, d.o.z);
    scene.add(mesh);
    grens.push({
      m: mesh,
      v: new T.Vector3(d.v.x, d.v.y, d.v.z),
      w: new T.Vector3(-9, 2, -4), t: 2.9, st: 0, remote: true
    });
  }

  function handleDamage(d) {
    if (d.victimId === MP.id) {
      if (d.attackerId === MP.id) return; // свой взрыв уже применился локально в boom()
      if (d.died) {
        const info = $('mpDeathInfo');
        if (info) info.textContent = `Тебя уложил ${d.attackerName || 'враг'}${d.head ? ' (выстрел в голову)' : ''}. Возрождение — на улице у дома.`;
      }
      hurtPl(d.dmg);
      P.hp = Math.max(0, d.hp);
      if (d.died && P.hp > 0) { P.hp = 0; MP.onLocalDeath(); }
      renderPlayers();
      return;
    }
    const r = MP.remotes.get(d.victimId);
    if (r) {
      r.hp = Math.max(0, d.hp);
      if (d.died) r.alive = false;
      drawPlate(r);
    }
    renderPlayers();
  }

  // ---------- сокет ----------
  function bindSocket() {
    const s = MP.socket;
    s.on('connect', () => {
      MP.connected = true;
      status('Подключено. Вход в комнату…');
      if (MP._wantJoin) s.emit('join', { name: MP.name, room: MP.room });
    });
    s.on('disconnect', () => {
      MP.connected = false;
      status('Соединение потеряно. Переподключение…');
    });
    s.on('full', d => status(`Комната полна (макс. ${d.max}). Придумай другой код.`));
    s.on('welcome', data => {
      MP.id = data.id;
      MP.active = true;
      MP.connected = true;
      const sp = data.spawn || { x: -5, y: 0, z: -3.5, yaw: Math.PI / 2 };
      P.p.set(sp.x, sp.y || 0, sp.z);
      P.v.set(0, 0, 0);
      P.yaw = sp.yaw != null ? sp.yaw : Math.PI / 2;
      P.pitch = 0;
      P.hp = 100;
      P.lock = 0;
      stage = 1; // пропускаем одиночное интро — сразу свободная игра на улице
      if (data.doors) for (const k in data.doors) { const idx = +k; if (doors[idx]) doors[idx].tg = data.doors[k]; }
      if (data.mbOpen) mb.open = 1;
      (data.players || []).forEach(p => { if (p.id !== MP.id) applyState(createRemote(p), p, true); });
      const btn = $('mpChatBtn');
      if (btn) btn.classList.remove('hide');
      status(`В сети: комната «${MP.room}», ты — ${MP.name}. Друзья вводят тот же код комнаты.`);
      try { setObj('По сети: осматривайтесь, двери и ящик общие. T / Enter — чат.', null); } catch (e) {}
      addChat('', `Ты зашёл в комнату «${MP.room}»`, null, true);
      sendState();
      renderPlayers();
    });
    s.on('players', list => {
      MP._playersCache = list;
      const ids = new Set(list.map(p => p.id));
      for (const id of [...MP.remotes.keys()]) if (!ids.has(id)) removeRemote(id);
      list.forEach(p => { if (p.id !== MP.id) applyState(createRemote(p), p, false); });
      renderPlayers();
    });
    s.on('playerJoined', p => {
      if (p.id === MP.id) return;
      applyState(createRemote(p), p, true);
      addChat('', `${p.name} зашёл в игру`, null, true);
      renderPlayers();
    });
    s.on('playerLeft', d => {
      removeRemote(d.id);
      addChat('', `${d.name} вышел`, null, true);
      renderPlayers();
    });
    s.on('playerState', p => {
      if (p.id === MP.id) return;
      applyState(createRemote(p), p, false);
    });
    s.on('playerReload', d => {
      const r = MP.remotes.get(d.id);
      if (r) r.reloadAt = performance.now();
    });
    s.on('playerSwap', d => {
      const r = MP.remotes.get(d.id);
      if (r) { r.wi = d.wi; r.armed = d.armed; r.knife = d.knife; buildGun(r); }
    });
    s.on('playerSlash', d => {
      const r = MP.remotes.get(d.id);
      if (r) r.slashAt = performance.now();
    });
    s.on('shot', data => renderRemoteShot(data));
    s.on('damage', d => handleDamage(d));
    s.on('killfeed', d => {
      killfeed(`${d.killer} ${d.melee ? '🔪' : d.explosion ? '💣' : '🔫'} → ${d.victim}${d.head ? ' (в голову)' : ''}`);
    });
    s.on('grenadeThrow', d => spawnRemoteGrenade(d));
    s.on('explosionFx', d => {
      // убираем ближайшую удалённую гранату (она уже взорвалась у всех)
      for (let i = grens.length - 1; i >= 0; i--) {
        const q = grens[i];
        if (q.remote && q.m.position.distanceTo(new T.Vector3(d.c.x, d.c.y, d.c.z)) < 4) {
          scene.remove(q.m); grens.splice(i, 1);
        }
      }
      MP._suppressBoom = true; MP._suppressHurt = true;
      try { boom(new T.Vector3(d.c.x, d.c.y, d.c.z), d.r || 9, 0); }
      finally { MP._suppressBoom = false; MP._suppressHurt = false; }
    });
    s.on('doorSync', d => { if (doors[d.idx]) doors[d.idx].tg = d.tg; });
    s.on('mailboxSync', () => { mb.open = 1; });
    s.on('chatMsg', d => addChat(d.name, d.text, d.color, false));
    s.on('respawned', d => {
      P.p.set(d.x, d.y, d.z);
      P.v.set(0, 0, 0);
      P.yaw = d.yaw != null ? d.yaw : Math.PI / 2;
      P.pitch = 0;
      P.hp = 100;
      P.lock = 0;
      MP._dead = false;
      $('mpRespawn').classList.add('hide');
      const info = $('mpDeathInfo'); if (info) info.textContent = '';
      sendState();
      renderPlayers();
    });
    s.on('playerRespawned', p => {
      const r = createRemote(p);
      r.alive = true; r.hp = 100; r.deadT = 0;
      r.g.rotation.x = 0; r.g.rotation.z = 0;
      drawPlate(r);
      applyState(r, p, true);
      renderPlayers();
    });
  }

  // ---------- кнопки/чат/респавн ----------
  function initUI() {
    try {
      const savedName = localStorage.getItem('mpName');
      const savedRoom = localStorage.getItem('mpRoom');
      if (savedName) $('mpName').value = savedName;
      if (savedRoom) $('mpRoom').value = savedRoom;
    } catch (e) {}

    $('mpJoin').addEventListener('click', () => {
      MP.name = (($('mpName').value || 'Боец').trim().slice(0, 24)) || 'Боец';
      MP.room = (($('mpRoom').value || 'default').trim().slice(0, 32)) || 'default';
      try { localStorage.setItem('mpName', MP.name); localStorage.setItem('mpRoom', MP.room); } catch (e) {}
      if (typeof io === 'undefined') {
        status('Socket.IO не загрузился. Открывай игру через сервер (Render), а не файлом с диска.');
        return;
      }
      MP._wantJoin = true;
      if (!MP.socket) { MP.socket = io({ transports: ['websocket', 'polling'] }); bindSocket(); }
      status('Подключение к комнате «' + MP.room + '»…');
      if (MP.socket.connected) MP.socket.emit('join', { name: MP.name, room: MP.room });
      // стартуем игру как кнопка «В БОЙ» (звук, pointer lock, run=1)
      setTimeout(() => { if (!run) $('go').click(); }, 60);
    });

    $('mpRespawnBtn').addEventListener('click', () => {
      if (MP.socket && MP.connected) MP.socket.emit('respawn', {});
      $('mpRespawn').classList.add('hide');
      MP._dead = false;
      P.hp = 100;
      if (!touch) { try { rd.domElement.requestPointerLock(); } catch (e) {} }
    });

    const chatBtn = $('mpChatBtn');
    if (chatBtn) chatBtn.addEventListener('click', () => {
      if ($('mpChat').classList.contains('hide')) openChat(); else closeChat(true);
    });
    $('mpChatSend').addEventListener('click', sendChat);
    $('mpChatIn').addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.code === 'Enter') sendChat();
      if (e.code === 'Escape') closeChat(true);
    });
    addEventListener('keydown', e => {
      if (!MP.active || MP._dead) return;
      if (document.activeElement === $('mpChatIn')) return;
      if ((e.code === 'KeyT' || e.code === 'Enter') && run && !P.uiOpen) {
        if (document.pointerLockElement || touch) { openChat(); }
      }
    });
  }

  // ---------- главный MP-цикл: отправка состояния + анимация чужих игроков ----------
  let lastT = performance.now();
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    if (!MP.active) return;
    if (run && !MP._dead && now - MP._lastSend > 50) { MP._lastSend = now; sendState(); }
    const k = 1 - Math.exp(-dt * 14);
    for (const r of MP.remotes.values()) {
      r.x += (r.tx - r.x) * k;
      r.y += (r.ty - r.y) * k;
      r.z += (r.tz - r.z) * k;
      let dy = ((r.tyaw - r.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      r.yaw += dy * k;
      r.pitch += (r.tpitch - r.pitch) * k;
      const g = r.g, n = r.n;
      const spd = r.speed || 0;
      if (spd > 0.3) r.phase += dt * (4 + spd * 1.7);
      const swing = Math.sin(r.phase) * Math.min(1, spd / 4) * 0.65;
      const cr = r.crouch || 0;
      g.position.set(r.x, r.y, r.z);
      g.rotation.y = r.yaw + Math.PI;
      if (!r.alive) {
        r.deadT = Math.min(1, r.deadT + dt * 3);
        g.rotation.x = -1.45 * r.deadT;
        g.rotation.z = 0.25 * r.deadT;
        g.position.y = r.y + 0.14 * r.deadT;
        n.lL.rotation.x = n.lR.rotation.x = 0;
        n.aL.rotation.x = n.aR.rotation.x = 0.15;
        r.holder.visible = false;
        if (r.knifeMesh) r.knifeMesh.visible = false;
        continue;
      }
      g.rotation.x = 0; g.rotation.z = 0;
      g.position.y = r.y - cr * 0.18;
      // ноги
      n.lL.rotation.x = swing - cr * 1.25;
      n.lR.rotation.x = -swing - cr * 0.55;
      // руки и оружие
      const pitch = r.pitch;
      const slashing = now - r.slashAt < 320;
      if (r.knife && !r.armed) {
        n.aR.rotation.x = slashing ? -2.1 : -0.85 + Math.sin(r.phase) * 0.08;
        n.aL.rotation.x = Math.sin(r.phase) * 0.1;
        r.holder.visible = false;
        if (r.knifeMesh) r.knifeMesh.visible = true;
      } else if (r.armed) {
        n.aR.rotation.x = -1.28 - pitch * 0.55 + r.kick * 0.22;
        n.aL.rotation.x = -1.08 - pitch * 0.55;
        r.holder.visible = true;
        if (r.knifeMesh) r.knifeMesh.visible = false;
      } else {
        n.aR.rotation.x = -swing * 0.7;
        n.aL.rotation.x = swing * 0.7;
        r.holder.visible = false;
        if (r.knifeMesh) r.knifeMesh.visible = false;
      }
      // перезарядка — ствол вниз
      const rlT = (now - r.reloadAt) / 1400;
      const rlDip = (rlT >= 0 && rlT < 1) ? Math.sin(rlT * Math.PI) * 0.55 : 0;
      r.holder.rotation.x = -pitch + r.kick * 0.1 + rlDip;
      r.flash.visible = r.kick > 0.45 && r.armed;
      if (r.flash) r.flash.scale.setScalar(0.7 + r.kick * 0.7);
      r.kick = Math.max(0, r.kick - dt * 9);
      // голова смотрит туда же, куда игрок (pitch/yaw уже на группе)
      n.head.rotation.x = -pitch * 0.75;
      n.head.rotation.y = 0;
      // табличка всегда над головой, присед её опускает
      r.plate.position.y = 2.12 - cr * 0.45;
    }
  }
  requestAnimationFrame(tick);

  initUI();
})();
