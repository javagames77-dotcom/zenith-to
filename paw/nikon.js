// Зеніт-Авто.фото — приём кадров с Nikon по USB, когда снимают кнопкой на самом фотоаппарате.
// Своя небольшая реализация протокола PTP поверх WebUSB. Сторонних библиотек нет.
// Камера остаётся под управлением фотографа: фокус, видоискатель и спуск работают как обычно.
const OK = 0x2001, BUSY = 0x2019, SESSION_OPEN = 0x201E;
const OP = { info: 0x1001, open: 0x1002, close: 0x1003, handles: 0x1007, objInfo: 0x1008, object: 0x1009, getProp: 0x1015, setProp: 0x1016, mode: 0x90C2, events: 0x90C7,
  ready: 0x90C8, lvOn: 0x9201, lvOff: 0x9202, lvImg: 0x9203, shot: 0x9207, shotRam: 0x90CB, shotStd: 0x100E };
const NO_FOCUS = 0xA002, NOT_READY = 0xA004, NOT_LIVE = 0xA00B, PROP_LIVE = 0xD1A2, PROP_WHY = 0xD1A4;
// почему камера не включает живой экран (биты LiveViewProhibitCondition)
const WHY = [[8, 'battery'], [17, 'hot'], [9, 'lens'], [5, 'ring'], [14, 'card'], [18, 'card'], [19, 'card'], [20, 'card'], [31, 'dial'], [21, 'bulb']];
const EV_ADDED = 0x4002, EV_ADDED_RAM = 0xC101, PROP_MEDIA = 0xD10B, JPEG = 0x3801, FOLDER = 0x3001;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = n => '0x' + n.toString(16).toUpperCase();
const TEXT = { 0x2002: 'общая ошибка', 0x2003: 'сеанс не открыт', 0x2005: 'команда не поддерживается', 0x2009: 'кадр не найден', 0x200C: 'карта заполнена', 0x2013: 'нет доступа к карте', 0x2019: 'камера занята' };

export class NikonError extends Error { constructor(kind, msg) { super(msg); this.name = 'NikonError'; this.kind = kind; } }

class Reader {
  constructor(buf) { this.v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); this.p = 0; }
  u8() { return this.v.getUint8(this.p++); }
  u16() { const x = this.v.getUint16(this.p, true); this.p += 2; return x; }
  u32() { const x = this.v.getUint32(this.p, true); this.p += 4; return x; }
  str() { const n = this.u8(); let s = ''; for (let i = 0; i < n; i++) { const c = this.u16(); if (c) s += String.fromCharCode(c); } return s; }
  list(f) { const n = this.u32(), a = []; for (let i = 0; i < n; i++) a.push(f.call(this)); return a; }
}

export class NikonTether {
  static filters = [{ vendorId: 0x04b0, classCode: 6, subclassCode: 1 }];
  static supported() { return !!navigator.usb; }
  static pick() { return navigator.usb.requestDevice({ filters: NikonTether.filters }); }
  static async known() { return (await navigator.usb.getDevices()).filter(d => d.vendorId === 0x04b0); }

  #dev; #ifc; #in; #out; #tid = 0; #rest = new Uint8Array(0); #run = false; #known = new Set(); #ops = new Set(); #loop = null; #prior = null; #missed = []; #jobs = []; #live = false; #drop = () => {}; #gone = new Promise((_, no) => { this.#drop = no; });
  onlog = () => {}; onphoto = async () => {}; onstart = () => {}; onskip = () => {}; onframe = null; onlive = null;
  model = '';
  // prior — список кадров на карте до обрыва связи: всё новое снято без кабеля, его надо забрать
  constructor(dev, prior) { this.#dev = dev; this.#prior = prior || null; this.#gone.catch(() => {}); }
  get known() { return this.#known; }

  async connect() {
    const d = this.#dev;
    try { await d.open(); } catch (e) { throw new NikonError('open', e.message); }
    try {
      if (!d.configuration) await d.selectConfiguration(1);
      for (const i of d.configuration.interfaces) for (const a of i.alternates) if (a.interfaceClass === 6 && !this.#in) {
        const e = a.endpoints.filter(x => x.type === 'bulk');
        this.#ifc = i.interfaceNumber; this.#in = e.find(x => x.direction === 'in'); this.#out = e.find(x => x.direction === 'out');
      }
      if (!this.#in || !this.#out) throw new NikonError('other', 'у камеры не найден канал для фото');
      try { await d.claimInterface(this.#ifc); } catch (e) { throw new NikonError('claim', e.message); }
      await this.#openSession();
      const info = new Reader((await this.#need(OP.info)).data);
      info.u16(); info.u32(); info.u16(); info.str(); info.u16();
      this.#ops = new Set(info.list(info.u16)); info.list(info.u16); const props = new Set(info.list(info.u16)); info.list(info.u16); info.list(info.u16);
      info.str(); this.model = info.str();
      // Управление — у фотографа, а кадры — на карту: другая программа могла оставить иначе.
      if (this.#ops.has(OP.lvOff)) { const l = await this.#cmd(OP.getProp, [PROP_LIVE]); if (l.code === OK && l.data[0]) await this.#cmd(OP.lvOff); }
      if (this.#ops.has(OP.mode)) await this.#cmd(OP.mode, [0]);
      const m = await this.#cmd(OP.getProp, [PROP_MEDIA]);
      if (m.code === OK && m.data.length === 1 && m.data[0] !== 0) { const r = await this.#cmd(OP.setProp, [PROP_MEDIA], new Uint8Array([0])); this.onlog('Кадры переключены на карту памяти: ' + (r.code === OK ? 'да' : 'нет, ' + this.#txt(r.code))); }
      if (!this.#ops.has(OP.events)) this.onlog('Камера не сообщает о новых кадрах, буду проверять карту');
      this.#known = new Set(await this.#handles());
      if (this.#prior) {
        const now = [...this.#known], same = now.filter(h => this.#prior.has(h)).length, fresh = now.filter(h => !this.#prior.has(h));
        // карта та же (хотя бы половина кадров на месте) и новых немного — забираем
        if (fresh.length && fresh.length <= 30 && same >= Math.min(this.#prior.size, now.length) / 2) { this.#missed = fresh; fresh.forEach(h => this.#known.delete(h)); }
      }
      this.onlog('На карте объектов: ' + this.#known.size + (this.#missed.length ? ', снято без связи: ' + this.#missed.length : ''));
    } catch (e) { await this.#shut(); throw e; }
    this.#run = true;
    return this.model;
  }
  // Крутится, пока камера подключена. Завершается ошибкой, если связь пропала.
  watch() { return this.#loop = this.#watch(); }
  async #watch() {
    let scan = Date.now();
    try {
      for (const h of this.#missed.splice(0)) if (this.#run) await this.#take(h, 'без связи');
      let polled = 0;
      while (this.#run) {
        while (this.#jobs.length) {
          const j = this.#jobs.shift();
          try { j.ok(await j.fn()); } catch (e) { j.no(e); if (['io', 'timeout'].includes(e.kind) || e.name !== 'NikonError') throw e; }
        }
        if (this.#live && Date.now() - polled < 500) { await this.#frame(); continue; }
        polled = Date.now();
        const add = [];
        if (this.#ops.has(OP.events)) {
          const r = await this.#cmd(OP.events);
          if (r.code === OK && r.data.length >= 2) {
            const x = new Reader(r.data), n = x.u16();
            for (let i = 0; i < n && x.p + 6 <= r.data.length; i++) { const c = x.u16(), p = x.u32(); if (c === EV_ADDED && !this.#known.has(p)) add.push([p, 'событие']); else if (c === EV_ADDED_RAM) add.push([p || 0xFFFF0001, 'память']); }
          } else if (r.code !== OK && r.code !== BUSY) this.onlog('События: ' + this.#txt(r.code));
        }
        // Подстраховка: раз в 4 секунды сверяем список кадров на карте.
        if (!add.length && !this.#live && Date.now() - scan > 4000) {
          const now = await this.#handles(true);
          if (now) { for (const h of now) if (!this.#known.has(h)) add.push([h, 'сверка карты']); this.#known = new Set(now.filter(h => this.#known.has(h))); }
          scan = Date.now();
        }
        for (const [h, how] of add) if (this.#run) await this.#take(h, how);
        if (add.length) scan = Date.now(); else if (!this.#live) await sleep(250);
      }
    } finally { this.#run = false; for (const j of this.#jobs.splice(0)) j.no(new NikonError('io', 'связь потеряна')); if (this.#live) { this.#live = false; await this.#cmd(OP.lvOff, [], null, 1500).catch(() => {}); } await this.#shut(); }
  }
  // кабель выдернут: не ждём ответа на начатую команду
  lost(dev) { if (!dev || dev === this.#dev) { this.#run = false; this.#drop(new NikonError('io', 'кабель выдернут')); } }
  async stop() { this.#run = false; try { await this.#loop; } catch (_) {} }

  // ─── Дистанционка: живой экран и спуск с планшета ───
  canRemote() { return this.#ops.has(OP.lvOn) && this.#ops.has(OP.lvImg); }
  #ask(fn) { return new Promise((ok, no) => { if (!this.#run) no(new NikonError('io', 'нет связи')); else this.#jobs.push({ fn, ok, no }); }); }
  remote(on) { return this.#ask(() => on ? this.#liveOn() : this.#liveOff(true)); }
  shoot() { return this.#ask(() => this.#shoot()); }
  async #ready(ms) {                    // ждём, пока камера закончит начатое
    for (const t = Date.now(); Date.now() - t < ms;) { const r = this.#ops.has(OP.ready) ? await this.#cmd(OP.ready) : { code: OK }; if (r.code !== BUSY) return r.code; await sleep(60); }
    return BUSY;
  }
  #media(v) { return this.#cmd(OP.setProp, [PROP_MEDIA], new Uint8Array([v])); }
  async #liveOn() {
    if (this.#live) return;
    if (this.#ops.has(OP.mode)) await this.#cmd(OP.mode, [1]);
    await this.#media(1);               // живой экран у Nikon включается только с записью в память камеры
    let why = 0, code = 0;
    for (const t = Date.now(); Date.now() - t < 6000; await sleep(200)) {
      const w = await this.#cmd(OP.getProp, [PROP_WHY]);
      why = w.code === OK && w.data.length >= 4 ? new Reader(w.data).u32() : 0;
      if (why && WHY.some(([b]) => why & (1 << b))) break;   // само не пройдёт
      if (why) continue;                                     // камера ещё обрабатывает прошлый кадр
      code = (await this.#cmd(OP.lvOn)).code;
      if (code === OK || code === BUSY) { code = await this.#ready(4000); if (code === OK) { this.#live = true; this.onlog('Живой экран включён'); return; } }
    }
    await this.#liveOff(true);
    const k = WHY.find(([b]) => why & (1 << b));
    this.onlog('Живой экран не включился: ' + hex(why >>> 0) + ' / ' + hex(code));
    throw new NikonError(k ? k[1] : 'live', 'живой экран не включился');
  }
  async #liveOff(release) {
    if (this.#live) { this.#live = false; await this.#cmd(OP.lvOff); await this.#ready(4000); }
    await this.#media(0);
    if (release && this.#ops.has(OP.mode)) await this.#cmd(OP.mode, [0]);   // кнопки снова у фотографа
  }
  async #frame() {
    const r = await this.#cmd(OP.lvImg);
    if (r.code === NOT_LIVE) { this.#live = false; try { await this.#liveOn(); } catch (e) { if (e.kind === 'io') throw e; if (this.onlive) this.onlive(e); } return; }
    if (r.code !== OK) { await sleep(30); return; }
    const d = r.data; let i = 0; while (i + 2 < d.length && !(d[i] === 0xFF && d[i + 1] === 0xD8 && d[i + 2] === 0xFF)) i++;
    if (i + 2 < d.length && this.onframe) try { await this.onframe(new Blob([d.subarray(i)], { type: 'image/jpeg' })); } catch (_) {}   // битый кадр пропускаем
  }
  async #shoot() {
    const back = this.#live, t0 = Date.now(); let code = 0, got = false, err = null;
    try {
      await this.#liveOff(false);
      const tries = this.#ops.has(OP.shot) ? [[OP.shot, [0xFFFFFFFE, 0]], [OP.shot, [0xFFFFFFFE, 1]]] : [...(this.#ops.has(OP.shotRam) ? [[OP.shotRam, []]] : []), [OP.shotStd, [0, 0]]];   // с автофокусом, на карту; не вышло — в память камеры
      for (const [op, p] of tries) {
        for (let n = 0; n < 60; n++) { code = (await this.#cmd(op, p)).code; if (code !== BUSY && code !== NOT_READY) break; await sleep(50); }
        if (code === OK || code === NO_FOCUS) break;
        this.onlog('Спуск ' + hex(op) + ': ' + this.#txt(code));
      }
      if (code === OK) { const r = await this.#ready(40000); if (r === NO_FOCUS) code = r; }
      if (code === NO_FOCUS) throw new NikonError('focus', 'камера не сфокусировалась');
      if (code !== OK) throw new NikonError('shot', this.#txt(code));
      // забираем кадр сразу
      for (const t = Date.now(); !got && Date.now() - t < 12000; await sleep(80)) {
        const add = [];
        if (this.#ops.has(OP.events)) { const r = await this.#cmd(OP.events); if (r.code === OK && r.data.length >= 2) { const x = new Reader(r.data), n = x.u16(); for (let i = 0; i < n && x.p + 6 <= r.data.length; i++) { const c = x.u16(), h = x.u32(); if (c === EV_ADDED && !this.#known.has(h)) add.push([h, 'с экрана']); else if (c === EV_ADDED_RAM) add.push([h || 0xFFFF0001, 'память']); } } }
        if (!add.length && Date.now() - t > 3000) for (const h of (await this.#handles(true)) || []) if (!this.#known.has(h)) add.push([h, 'с экрана']);
        for (const [h, how] of add) { await this.#take(h, how); got = true; }
      }
      if (!got) throw new NikonError('shot', 'кадр не появился');
      this.onlog('Снято с экрана за ' + (Date.now() - t0) + ' мс');
    } catch (e) { err = e; }
    if (err && (err.kind === 'io' || err.kind === 'timeout' || err.name !== 'NikonError')) throw err;
    if (back) try { await this.#liveOn(); } catch (e) { if (e.kind === 'io') throw e; if (this.onlive) this.onlive(e); }
    if (err) throw err;
  }
  async #take(h, how) {
    try { await this.#fetch(h, how); }
    catch (e) { this.#known.delete(h); throw e; }        // связь оборвалась на середине: после подключения заберём снова
  }
  async #fetch(h, how) {
    const t0 = performance.now(); let r;
    for (let i = 0; i < 40; i++) { r = await this.#cmd(OP.objInfo, [h]); if (r.code !== BUSY) break; await sleep(100); }
    if (how !== 'память') this.#known.add(h);
    if (r.code !== OK) { this.onlog('Кадр ' + hex(h) + ' пропущен: ' + this.#txt(r.code)); return; }
    const x = new Reader(r.data); x.u32(); const fmt = x.u16(); x.u16(); const size = x.u32(); x.p = 52; const name = x.str();
    if (fmt === FOLDER) return;
    if (fmt !== JPEG && !/\.jpe?g$/i.test(name)) { this.onlog('Файл ' + name + ' не JPEG, пропущен'); this.onskip(name); return; }
    this.onstart(name, how);
    for (let i = 0; i < 40; i++) { r = await this.#cmd(OP.object, [h]); if (r.code !== BUSY) break; await sleep(100); }
    if (r.code !== OK) { this.onlog('Кадр ' + name + ' не получен: ' + this.#txt(r.code)); this.onskip(name); return; }
    if (size && size !== 0xFFFFFFFF && r.data.length !== size) this.onlog('Внимание: размер ' + name + ' отличается (' + r.data.length + ' вместо ' + size + ')');
    const file = new File([r.data], name || 'photo.jpg', { type: 'image/jpeg' });
    try { await this.onphoto(file, { ms: performance.now() - t0, how }); } catch (e) { this.onlog('Кадр ' + name + ' не показан: ' + e.message); }
  }
  async #handles(soft) {
    const r = await this.#cmd(OP.handles, [0xFFFFFFFF, 0, 0]);
    if (r.code !== OK) { if (!soft) this.onlog('Список кадров: ' + this.#txt(r.code)); return soft ? null : []; }
    const x = new Reader(r.data); return x.list(x.u32);
  }
  #txt(c) { return (TEXT[c] || 'ответ камеры') + ' ' + hex(c); }

  // ─── Протокол ───
  async #openSession() {
    for (let n = 0; n < 2; n++) {
      try {
        this.#tid = 0; this.#rest = new Uint8Array(0);
        const r = await this.#cmd(OP.open, [1], null, 4000);
        if (r.code === SESSION_OPEN) { this.#tid = 1; await this.#cmd(OP.close); this.#tid = 0; const q = await this.#cmd(OP.open, [1]); if (q.code === OK || q.code === SESSION_OPEN) return; }
        if (r.code === OK) return;
        this.onlog('Начало сеанса: ' + this.#txt(r.code));
      } catch (e) { if (n) throw e; }
      // Камера осталась в середине прошлой передачи: стандартный сброс PTP.
      this.onlog('Сбрасываю прошлый сеанс камеры');
      await this.#dev.controlTransferOut({ requestType: 'class', recipient: 'interface', request: 0x66, value: 0, index: this.#ifc }).catch(() => {});
      await this.#dev.clearHalt('in', this.#in.endpointNumber).catch(() => {}); await this.#dev.clearHalt('out', this.#out.endpointNumber).catch(() => {});
      await sleep(500);
    }
    throw new NikonError('session', 'камера не начала сеанс');
  }
  async #need(op, p) { const r = await this.#cmd(op, p); if (r.code !== OK) throw new NikonError('other', this.#txt(r.code)); return r; }
  async #cmd(op, params = [], send = null, ms = 30000) {
    let timer;
    const limit = new Promise((_, no) => { timer = setTimeout(() => no(new NikonError('timeout', 'нет ответа на команду ' + hex(op))), ms); });
    const work = this.#exchange(op, params, send); work.catch(() => {});
    try { return await Promise.race([work, limit, this.#gone]); } finally { clearTimeout(timer); }
  }
  async #exchange(op, params, send) {
    const tid = op === OP.open ? 0 : ++this.#tid;
    const c = new DataView(new ArrayBuffer(12 + params.length * 4));
    c.setUint32(0, c.byteLength, true); c.setUint16(4, 1, true); c.setUint16(6, op, true); c.setUint32(8, tid, true);
    params.forEach((v, i) => c.setUint32(12 + i * 4, v, true));
    await this.#write(c.buffer);
    if (send) { const b = new Uint8Array(12 + send.length), v = new DataView(b.buffer); v.setUint32(0, b.length, true); v.setUint16(4, 2, true); v.setUint16(6, op, true); v.setUint32(8, tid, true); b.set(send, 12); await this.#write(b); }
    let data = new Uint8Array(0);
    for (;;) {
      const b = await this.#read();
      if (b.tid !== tid && b.tid !== 0 && op !== OP.open) continue;       // хвост прошлой команды
      if (b.type === 2) data = b.body; else if (b.type === 3) return { code: b.code, data };
    }
  }
  async #write(buf) { const r = await this.#dev.transferOut(this.#out.endpointNumber, buf); if (r.status !== 'ok') { await this.#dev.clearHalt('out', this.#out.endpointNumber).catch(() => {}); throw new NikonError('io', 'передача: ' + r.status); } }
  async #read() {
    let head = this.#rest; this.#rest = new Uint8Array(0);
    const pull = async want => {
      const ps = this.#in.packetSize, r = await this.#dev.transferIn(this.#in.endpointNumber, Math.min(Math.ceil(want / ps) * ps, 262144));
      if (r.status !== 'ok') { await this.#dev.clearHalt('in', this.#in.endpointNumber).catch(() => {}); throw new NikonError('io', 'приём: ' + r.status); }
      return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    };
    while (head.length < 12) { const p = await pull(16384); if (!p.length) continue; const j = new Uint8Array(head.length + p.length); j.set(head); j.set(p, head.length); head = j; }
    const v = new DataView(head.buffer, head.byteOffset, 12), len = v.getUint32(0, true);
    if (len < 12 || len > 200e6) throw new NikonError('io', 'непонятный ответ камеры');
    const all = new Uint8Array(len); let got = Math.min(head.length, len); all.set(head.subarray(0, got));
    if (head.length > len) this.#rest = head.slice(len);
    while (got < len) { const p = await pull(len - got), n = Math.min(p.length, len - got); all.set(p.subarray(0, n), got); got += n; if (p.length > n) this.#rest = p.slice(n); }
    return { type: v.getUint16(4, true), code: v.getUint16(6, true), tid: v.getUint32(8, true), body: all.subarray(12) };
  }
  async #shut() {
    const d = this.#dev; if (!d.opened) return;
    try { await this.#cmd(OP.close, [], null, 1000); } catch (_) {}
    try { await d.releaseInterface(this.#ifc); } catch (_) {} try { await d.close(); } catch (_) {}
  }
}
