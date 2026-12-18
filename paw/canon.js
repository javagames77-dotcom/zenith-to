// Зеніт-Авто.фото — Canon EOS по USB: кадры с кнопки камеры, живой экран и спуск с экрана.
// Своя реализация протокола PTP поверх WebUSB, без библиотек. Синтаксис намеренно простой: работает в старых Chrome на ТСД.
(function () {
  'use strict';
  var OK = 0x2001, BUSY = 0x2019, SESSION_OPEN = 0x201E, NOT_READY = 0xA102;
  var OP = { info: 0x1001, open: 0x1002, close: 0x1003, handles: 0x1007, objInfo: 0x1008, object: 0x1009, part: 0x101B,
    partEos: 0x9107, setProp: 0x9110, remote: 0x9114, evMode: 0x9115, events: 0x9116, done: 0x9117, keep: 0x911D, stores: 0x9101, storesStd: 0x1004, list: 0x9109, press: 0x9128, release: 0x9129, view: 0x9153 };
  var EV = { added: 0xC181, added64: 0xC1A7, send: 0xC186, send64: 0xC1A9, prop: 0xC189, list: 0xC18A, sleep: 0xC18D };
  var P = { dest: 0xD11C, out: 0xD1B0, evf: 0xD1B1, focus: 0xD1D3 }, DEST_PC = 4, JPEG = 0x3801, FOLDER = 0x3001, MB = 1048576;
  var TEXT = { 0x2002: 'общая ошибка', 0x2003: 'сеанс не открыт', 0x2005: 'команда не поддерживается', 0x2009: 'кадр не найден', 0x200C: 'карта заполнена', 0x2013: 'нет доступа к карте', 0x2019: 'камера занята', 0xA102: 'ещё не готово' };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var hex = function (n) { return '0x' + n.toString(16).toUpperCase(); };
  var txt = function (c) { return (TEXT[c] || 'ответ камеры') + ' ' + hex(c); };
  function CamError(kind, msg) { var e = new Error(msg); e.name = 'CamError'; e.kind = kind; return e; }
  var dead = function (e) { return e.name !== 'CamError' || e.kind === 'io' || e.kind === 'timeout'; };
  function view(b) { return new DataView(b.buffer, b.byteOffset, b.byteLength); }

  class CanonTether {
    constructor(dev, prior) {
      var me = this;
      this.dev = dev; this.prior = prior || null; this.model = ''; this.known = new Set(); this.ops = new Set(); this.props = {}; this.lists = {};
      this.tid = 0; this.rest = new Uint8Array(0); this.run = false; this.live = false; this.jobs = []; this.missed = []; this.loop = null; this.kept = 0;
      this.onlog = this.onstart = this.onskip = function () {}; this.onphoto = function () { return Promise.resolve(); }; this.onframe = null; this.onlive = null;
      this.gone = new Promise(function (_, no) { me.drop = no; }); this.gone.catch(function () {});
    }
    static known() { return navigator.usb.getDevices().then(function (a) { return a.filter(function (d) { return d.vendorId === 0x04a9; }); }); }
    static pick() { return navigator.usb.requestDevice({ filters: [{ vendorId: 0x04a9 }] }); }

    async connect() {
      var d = this.dev, me = this, i, r;
      try { await d.open(); } catch (e) { throw CamError('open', e.message); }
      try {
        if (!d.configuration) await d.selectConfiguration(1);
        d.configuration.interfaces.forEach(function (n) { n.alternates.forEach(function (a) {
          if (a.interfaceClass !== 6 || me.epIn) return;
          var e = a.endpoints.filter(function (x) { return x.type === 'bulk'; });
          me.ifc = n.interfaceNumber; me.epIn = e.find(function (x) { return x.direction === 'in'; }); me.epOut = e.find(function (x) { return x.direction === 'out'; });
        }); });
        if (!this.epIn || !this.epOut) throw CamError('usbmode', 'в камере включён другой режим USB');
        try { await d.claimInterface(this.ifc); } catch (e) { throw CamError('claim', e.message); }
        await this._session();
        r = await this._cmd(OP.info); if (r.code !== OK) throw CamError('other', txt(r.code));
        this._info(r.data);
        if (!this.ops.has(OP.remote) || !this.ops.has(OP.events)) throw CamError('other', 'эта модель не отдаёт кадры по USB');
        for (i = 0; i < 20; i++) { r = await this._cmd(OP.remote, [1]); if (r.code !== BUSY) break; await sleep(100); }
        if (r.code !== OK) this.onlog('Режим управления: ' + txt(r.code));
        r = await this._cmd(OP.evMode, [1]); if (r.code !== OK) this.onlog('Режим событий: ' + txt(r.code));
        for (i = 0; i < 12 && this.props[P.out] === undefined; i++) { await this._events(); await sleep(50); }
        this.out0 = this.props[P.out] & ~2; if (!(this.out0 >= 0)) this.out0 = 1;
        // кадры должны оставаться на карте; другая программа могла переключить на «только в компьютер»
        if (this.props[P.dest] === DEST_PC) {
          var card = (this.lists[P.dest] || []).find(function (v) { return v !== DEST_PC; });
          if (card !== undefined) { r = await this._set(P.dest, card); this.onlog('Кадры переключены на карту: ' + (r === OK ? 'да' : 'нет, ' + txt(r))); } else this.onlog('Карты нет, кадры идут из памяти камеры');
        }
        this.known = new Set(await this._handles() || []);
        if (this.prior) {
          var now = Array.from(this.known), old = this.prior, fresh = now.filter(function (h) { return !old.has(h); });
          if (fresh.length && fresh.length <= 60 && now.length - fresh.length >= Math.min(old.size, now.length) / 2) { this.missed = fresh; fresh.forEach(function (h) { me.known.delete(h); }); }
        }
        this.onlog('На карте объектов: ' + this.known.size + (this.missed.length ? ', снято без связи: ' + this.missed.length : '') + ', куда пишет: ' + this.props[P.dest] + ', экран: ' + this.props[P.out]);
      } catch (e) { await this._shut(); throw e; }
      this.run = true; return this.model;
    }
    watch() { this.loop = this._watch(); return this.loop; }
    async _watch() {
      var polled = 0, j, add, k;
      try {
        while (this.missed.length && this.run) await this._take({ id: this.missed.shift() }, 'без связи');
        while (this.run) {
          while (this.jobs.length) { j = this.jobs.shift(); try { j.ok(await j.fn()); } catch (e) { j.no(e); if (dead(e)) throw e; } }
          if (this.live && Date.now() - polled < 400) { await this._frame(); continue; }
          polled = Date.now(); add = await this._events();
          for (k = 0; k < add.length; k++) if (this.run) await this._take(add[k], 'кнопка камеры');
          if (Date.now() - this.kept > 20000) { this.kept = Date.now(); if (this.ops.has(OP.keep)) await this._cmd(OP.keep); }
          if (!add.length && !this.live) await sleep(200);
        }
      } finally {
        this.run = false; this.jobs.splice(0).forEach(function (x) { x.no(CamError('io', 'связь потеряна')); });
        if (this.live) { this.live = false; await this._set(P.out, this.out0).catch(function () {}); }
        await this._shut();
      }
    }
    lost(dev) { if (!dev || dev === this.dev) { this.run = false; this.drop(CamError('io', 'кабель выдернут')); } }
    async stop() { this.run = false; try { await this.loop; } catch (e) {} }

    // ─── Дистанционка ───
    canRemote() { return this.ops.has(OP.press) && this.ops.has(OP.view); }
    _ask(fn) { var me = this; return new Promise(function (ok, no) { if (!me.run) no(CamError('io', 'нет связи')); else me.jobs.push({ fn: fn, ok: ok, no: no }); }); }
    remote(on) { var me = this; return this._ask(function () { return on ? me._liveOn() : me._liveOff(); }); }
    shoot() { var me = this; return this._ask(function () { return me._shoot(); }); }
    async _liveOn() {
      if (this.live) return;
      var r, i, t = Date.now();
      if (this.props[P.evf] !== undefined && this.props[P.evf] !== 1) { r = await this._set(P.evf, 1); if (r !== OK && r !== BUSY) this.onlog('Включение экрана: ' + txt(r)); }
      for (i = 0; i < 30; i++) { r = await this._set(P.out, 2); if (r !== BUSY) break; await sleep(100); }
      if (r !== OK) { this.onlog('Живой экран не включился: ' + txt(r)); throw CamError('live', 'живой экран не включился'); }
      while (Date.now() - t < 6000) {
        r = await this._cmd(OP.view, [0x00200000, 0, 0]);
        if (r.code === OK && this._jpeg(r.data)) { this.live = true; this.seen = Date.now(); this.onlog('Живой экран включён за ' + (Date.now() - t) + ' мс'); return; }
        if (r.code !== OK && r.code !== BUSY && r.code !== NOT_READY) { this.onlog('Живой экран: ' + txt(r.code)); break; }
        this._later(await this._events()); await sleep(60);
      }
      await this._set(P.out, this.out0); throw CamError('live', 'живой экран не включился');
    }
    async _liveOff() { if (!this.live) return; this.live = false; var r = await this._set(P.out, this.out0); if (r !== OK) this.onlog('Выключение экрана: ' + txt(r)); }
    _jpeg(d) {                          // ответ — блоки «длина, тип, данные»; картинка — типы 1, 9, 11
      var v = view(d), p = 0, n, t, i;
      while (p + 8 <= d.length) { n = v.getUint32(p, true); t = v.getUint32(p + 4, true); if (n < 8 || p + n > d.length) break; if ((t === 1 || t === 9 || t === 11) && d[p + 8] === 0xFF && d[p + 9] === 0xD8) return d.subarray(p + 8, p + n); p += n; }
      for (i = 0; i + 2 < d.length; i++) if (d[i] === 0xFF && d[i + 1] === 0xD8 && d[i + 2] === 0xFF) return d.subarray(i);
      return null;
    }
    async _frame() {
      var r = await this._cmd(OP.view, [0x00200000, 0, 0]), j = r.code === OK ? this._jpeg(r.data) : null;
      if (!j) {
        await sleep(40); if (Date.now() - this.seen < 5000) return;
        this.live = false; try { await this._liveOn(); } catch (e) { if (dead(e)) throw e; if (this.onlive) this.onlive(e); } return;
      }
      this.seen = Date.now();
      if (this.onframe) try { await this.onframe(new Blob([j], { type: 'image/jpeg' })); } catch (e) {}
    }
    _later(a) { this.extra = (this.extra || []).concat(a); }
    async _press(n) { var r, i; for (i = 0; i < 40; i++) { r = await this._cmd(OP.press, [n, 0]); if (r.code !== BUSY) break; await sleep(50); } return r.code; }
    async _shoot() {
      var t0 = Date.now(), c, t, i, add, got = false;
      this._later(await this._events());
      this.sharp = false;
      c = await this._press(1);                       // полунажатие: камера фокусируется
      if (c !== OK) { await this._cmd(OP.release, [1]); throw CamError('shot', txt(c)); }
      for (t = Date.now(); !this.sharp && Date.now() - t < (this.answers ? 1500 : 400);) { this._later(await this._events()); await sleep(50); }
      c = await this._press(2);                       // полное нажатие
      await this._cmd(OP.release, [2]); await this._cmd(OP.release, [1]);
      if (c !== OK) throw CamError('shot', txt(c));
      for (t = Date.now(); !got && Date.now() - t < 10000; await sleep(60)) {
        add = await this._events();
        for (i = 0; i < add.length; i++) got = (await this._take(add[i], 'с экрана')) || got;
      }
      if (!got) throw CamError('focus', 'кадра нет, скорее всего камера не сфокусировалась');
      this.onlog('Снято с экрана за ' + (Date.now() - t0) + ' мс, фокус: ' + (this.sharp ? 'подтверждён' : 'без ответа'));
    }

    // ─── События и кадры ───
    async _events() {
      var add = this.extra || [], n, r, v, d, p, size, type, code, k, a; this.extra = [];
      for (n = 0; n < 8; n++) {
        r = await this._cmd(OP.events);
        if (r.code !== OK) { if (r.code !== BUSY) this.onlog('События: ' + txt(r.code)); break; }
        d = r.data; v = view(d); p = 0; k = 0;
        while (p + 8 <= d.length) {
          size = v.getUint32(p, true); type = v.getUint32(p + 4, true);
          if (size < 8 || p + size > d.length || (size === 8 && type === 0)) break;
          k++;
          if ((type === EV.prop || type === EV.list) && size >= 12) {
            code = v.getUint32(p + 8, true);
            if (type === EV.prop && code === P.focus) { if (this._str(d, p + 12, p + size).indexOf('select={}') < 0) this.sharp = this.answers = true; }
            else if (type === EV.prop && size >= 16) this.props[code] = v.getUint32(p + 12, true);
            else if (type === EV.list && size >= 20 && code === P.dest) { a = []; for (var q = p + 20; q + 4 <= p + size && a.length < v.getUint32(p + 16, true); q += 4) a.push(v.getUint32(q, true)); this.lists[code] = a; }
          } else if (type === EV.added && size > 0x28) add.push({ id: v.getUint32(p + 8, true), fmt: v.getUint16(p + 16, true), size: v.getUint32(p + 0x1C, true), name: this._str(d, p + 0x28, p + size) });
          else if (type === EV.added64 && size > 0x2C) add.push({ id: v.getUint32(p + 8, true), fmt: v.getUint16(p + 16, true), size: v.getUint32(p + 0x1C, true), name: this._str(d, p + 0x2C, p + size) });
          else if ((type === EV.send || type === EV.send64) && size > 0x1C) add.push({ id: v.getUint32(p + 8, true), fmt: v.getUint16(p + 12, true), size: v.getUint32(p + 0x14, true), name: this._str(d, p + 0x1C, p + size), ram: true });
          else if (type === EV.sleep) this.kept = 0;
          p += size;
        }
        if (!k) break;
      }
      var me = this; return add.filter(function (o) { return o.ram || !me.known.has(o.id); });
    }
    _str(d, a, b) { var s = ''; for (; a < b && d[a]; a++) s += String.fromCharCode(d[a]); return s; }
    async _take(o, how) { try { return await this._fetch(o, how); } catch (e) { this.known.delete(o.id); throw e; } }
    async _fetch(o, how) {
      var t0 = Date.now(), r, v, n, i, s, file;
      if (!o.ram) { if (this.known.has(o.id)) return false; this.known.add(o.id); }
      if (o.fmt === undefined || !o.size || !/\./.test(o.name || '')) {   // нет сведений в событии — спрашиваем
        for (i = 0; i < 30; i++) { r = await this._cmd(OP.objInfo, [o.id]); if (r.code !== BUSY) break; await sleep(100); }
        if (r.code !== OK) { this.onlog('Кадр ' + hex(o.id) + ' пропущен: ' + txt(r.code)); return false; }
        v = view(r.data); o.fmt = v.getUint16(4, true); o.size = v.getUint32(8, true); n = r.data[52]; s = ''; for (i = 0; i < n - 1; i++) s += String.fromCharCode(v.getUint16(53 + i * 2, true)); o.name = s;
      }
      if (o.fmt === FOLDER) return false;
      if (o.fmt !== JPEG && !/\.jpe?g$/i.test(o.name)) { this.onlog('Файл ' + o.name + ' не JPEG, пропущен'); this.onskip(o.name); if (o.ram) await this._cmd(OP.done, [o.id]); return false; }
      this.onstart(o.name, how);
      var data = await this._load(o); if (o.ram) await this._cmd(OP.done, [o.id]);
      if (!data) { this.onskip(o.name); return false; }
      file = new File([data], o.name || 'photo.jpg', { type: 'image/jpeg' });
      try { await this.onphoto(file, { ms: Date.now() - t0, how: how }); } catch (e) { this.onlog('Кадр ' + o.name + ' не показан: ' + e.message); }
      return true;
    }
    async _load(o) {                    // по 1 МБ: большие куски новые Canon не любят
      var ways = [OP.part, OP.partEos].filter(function (x) { return this.ops.has(x); }, this), w, all, p, r, i, bad;
      for (w = 0; w < ways.length; w++) {
        all = new Uint8Array(o.size); p = 0; bad = 0;
        while (p < o.size) {
          for (i = 0; i < 40; i++) { r = await this._cmd(ways[w], [o.id, p, Math.min(MB, o.size - p)]); if (r.code !== BUSY) break; await sleep(80); }
          if (r.code !== OK || !r.data.length) { bad = r.code; break; }
          all.set(r.data.subarray(0, Math.min(r.data.length, o.size - p)), p); p += r.data.length;
        }
        if (!bad) return all;
        this.onlog('Передача ' + hex(ways[w]) + ': ' + txt(bad));
      }
      r = await this._cmd(OP.object, [o.id]); if (r.code === OK) return r.data;
      this.onlog('Кадр ' + o.name + ' не получен: ' + txt(r.code)); return null;
    }
    async _handles() {                  // новые Canon на обычный запрос отвечают «0 кадров», тогда обходим папки карты их же командой
      var me = this, r, v, i, k, a = [], ids, todo = [], seen = 0, p, n, h, t = Date.now();
      var nums = function (d) { var x = view(d), c = d.length >= 4 ? x.getUint32(0, true) : 0, o = [], q; for (q = 0; q < c && 8 + q * 4 <= d.length; q++) o.push(x.getUint32(4 + q * 4, true)); return o; };
      r = await this._cmd(OP.handles, [0xFFFFFFFF, 0, 0]); if (r.code === OK) a = nums(r.data);
      if (a.length || !this.ops.has(OP.list)) return a;
      r = await this._cmd(this.ops.has(OP.stores) ? OP.stores : OP.storesStd); if (r.code !== OK) return a;
      ids = nums(r.data); ids.forEach(function (s) { if (s & 0xFFFF) todo.push([s, 0xFFFFFFFF]); });
      while (todo.length && seen++ < 60 && Date.now() - t < 8000) {
        k = todo.shift(); r = await this._cmd(OP.list, [k[0], k[1], 0x100000]); if (r.code !== OK) { this.onlog('Список карты: ' + txt(r.code)); break; }
        v = view(r.data); n = r.data.length >= 4 ? v.getUint32(0, true) : 0; p = 4;
        for (i = 0; i < n && p + 14 <= r.data.length; i++) { h = v.getUint32(p + 4, true); if (v.getUint16(p + 12, true) === FOLDER) todo.push([k[0], h]); else a.push(h); k[2] = v.getUint32(p, true); if (k[2] < 14) break; p += k[2]; }
      }
      return a;
    }
    async _set(prop, val) { var b = new Uint8Array(12), v = view(b); v.setUint32(0, 12, true); v.setUint32(4, prop, true); v.setUint32(8, val, true); var r = await this._cmd(OP.setProp, [], b); if (r.code === OK) this.props[prop] = val; return r.code; }
    _info(d) {
      var v = view(d), p = 8, me = this;
      var str = function () { var n = d[p++], s = '', i, c; for (i = 0; i < n; i++, p += 2) { c = v.getUint16(p, true); if (c) s += String.fromCharCode(c); } return s; };
      var list = function () { var n = v.getUint32(p, true), a = [], i; p += 4; for (i = 0; i < n; i++, p += 2) a.push(v.getUint16(p, true)); return a; };
      str(); p += 2; list().forEach(function (x) { me.ops.add(x); }); list(); list(); list(); list(); str(); this.model = str();
    }

    // ─── Протокол ───
    async _session() {
      var n, r, me = this, no = function () {};
      for (n = 0; n < 2; n++) {
        try {
          this.tid = 0; this.rest = new Uint8Array(0); r = await this._cmd(OP.open, [1], null, 4000);
          if (r.code === SESSION_OPEN) { this.tid = 1; await this._cmd(OP.close); this.tid = 0; r = await this._cmd(OP.open, [1]); if (r.code === SESSION_OPEN) return; }
          if (r.code === OK) return; this.onlog('Начало сеанса: ' + txt(r.code));
        } catch (e) { if (n) throw e; }
        this.onlog('Сбрасываю прошлый сеанс камеры');
        await me.dev.controlTransferOut({ requestType: 'class', recipient: 'interface', request: 0x66, value: 0, index: me.ifc }).catch(no);
        await me.dev.clearHalt('in', me.epIn.endpointNumber).catch(no); await me.dev.clearHalt('out', me.epOut.endpointNumber).catch(no); await sleep(500);
      }
      throw CamError('session', 'камера не начала сеанс');
    }
    async _cmd(op, params, send, ms) {
      var timer, work, limit = new Promise(function (_, no) { timer = setTimeout(function () { no(CamError('timeout', 'нет ответа на команду ' + hex(op))); }, ms || 30000); });
      work = this._exchange(op, params || [], send); work.catch(function () {});
      try { return await Promise.race([work, limit, this.gone]); } finally { clearTimeout(timer); }
    }
    async _exchange(op, params, send) {
      var tid = op === OP.open ? 0 : ++this.tid, c = new DataView(new ArrayBuffer(12 + params.length * 4)), data = new Uint8Array(0), b, v;
      c.setUint32(0, c.byteLength, true); c.setUint16(4, 1, true); c.setUint16(6, op, true); c.setUint32(8, tid, true);
      params.forEach(function (x, i) { c.setUint32(12 + i * 4, x, true); });
      await this._write(c.buffer);
      if (send) { b = new Uint8Array(12 + send.length); v = view(b); v.setUint32(0, b.length, true); v.setUint16(4, 2, true); v.setUint16(6, op, true); v.setUint32(8, tid, true); b.set(send, 12); await this._write(b); }
      for (;;) { b = await this._read(); if (b.tid !== tid && b.tid !== 0 && op !== OP.open) continue; if (b.type === 2) data = b.body; else if (b.type === 3) return { code: b.code, data: data }; }
    }
    async _write(buf) { var r = await this.dev.transferOut(this.epOut.endpointNumber, buf); if (r.status !== 'ok') { await this.dev.clearHalt('out', this.epOut.endpointNumber).catch(function () {}); throw CamError('io', 'передача: ' + r.status); } }
    async _pull(want) {
      var s = this.epIn.packetSize, r = await this.dev.transferIn(this.epIn.endpointNumber, Math.min(Math.ceil(want / s) * s, 262144));
      if (r.status !== 'ok') { await this.dev.clearHalt('in', this.epIn.endpointNumber).catch(function () {}); throw CamError('io', 'приём: ' + r.status); }
      return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    }
    async _read() {
      var head = this.rest, p, j, v, len, all, got, n; this.rest = new Uint8Array(0);
      while (head.length < 12) { p = await this._pull(16384); if (!p.length) continue; j = new Uint8Array(head.length + p.length); j.set(head); j.set(p, head.length); head = j; }
      v = view(head); len = v.getUint32(0, true); if (len < 12 || len > 200e6) throw CamError('io', 'непонятный ответ камеры');
      all = new Uint8Array(len); got = Math.min(head.length, len); all.set(head.subarray(0, got)); if (head.length > len) this.rest = head.slice(len);
      while (got < len) { p = await this._pull(len - got); n = Math.min(p.length, len - got); all.set(p.subarray(0, n), got); got += n; if (p.length > n) this.rest = p.slice(n); }
      return { type: v.getUint16(4, true), code: v.getUint16(6, true), tid: v.getUint32(8, true), body: all.subarray(12) };
    }
    async _shut() {
      var d = this.dev; if (!d.opened) return;
      try { if (this.ops.has(OP.remote)) { await this._cmd(OP.evMode, [0], null, 1000); await this._cmd(OP.remote, [0], null, 1000); } await this._cmd(OP.close, [], null, 1000); } catch (e) {}
      try { await d.releaseInterface(this.ifc); } catch (e) {} try { await d.close(); } catch (e) {}
    }
  }
  window.CanonTether = CanonTether;
})();
