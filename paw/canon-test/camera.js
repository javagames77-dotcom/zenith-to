// Модуль фотоаппарата: обёртка над web-gphoto2 (lib/libapi.js).
// Все команды идут к камере строго по одной. Текст ошибки камеры берём из её журнала.
import initModule from './lib/libapi.js';

const VENDORS = [0x04b0, 0x04a9];          // Nikon, Canon
const PTP = { classCode: 6, subclassCode: 1 };

export class CamError extends Error {
  constructor(op, message, details, fatal) {
    super(message); this.name = 'CamError'; this.op = op; this.details = details; this.fatal = fatal;
  }
}

export class PhotoCamera {
  #mod = null; #ctx = null; #tail = Promise.resolve(); #lines = null; #dead = false;
  onlog = () => {}; onslow = () => {};

  static supported() { return !!navigator.usb; }
  static pick() { return navigator.usb.requestDevice({ filters: VENDORS.map(vendorId => ({ vendorId, ...PTP })) }); }
  static async known() {
    return (await navigator.usb.getDevices()).filter(d => VENDORS.includes(d.vendorId));
  }
  get connected() { return !!this.#ctx && !this.#dead; }

  #run(op, fn, slowMs = 15000) {
    const job = this.#tail.then(async () => {
      if (this.#dead) throw new CamError(op, 'Связь потеряна. Обновите страницу', [], true);
      const lines = this.#lines = [];
      const slow = setTimeout(() => this.onslow(op, slowMs), slowMs);
      try { return await fn(); }
      catch (e) {
        if (e instanceof CamError) throw e;
        // Число — исключение C++ внутри библиотеки: это обычный отказ камеры, работать дальше можно.
        // RuntimeError — упала сама библиотека, поможет только обновление страницы.
        const fatal = e instanceof WebAssembly.RuntimeError;
        if (fatal) this.#dead = true;
        throw new CamError(op, typeof e === 'number' ? this.#cppText(e) : String((e && e.message) || e), lines.slice(), fatal);
      } finally { clearTimeout(slow); this.#lines = null; }
    });
    this.#tail = job.catch(() => {});
    return job;
  }
  // Текст std::runtime_error: по адресу исключения лежит vtable, за ней — указатель на строку.
  #cppText(ptr) {
    try {
      const u8 = this.#mod.HEAPU8, at = this.#mod.HEAPU32[(ptr >> 2) + 1]; let t = '';
      for (let i = at; at && i < at + 200 && u8[i]; i++) { if (u8[i] < 32 || u8[i] > 126) return 'код ' + ptr; t += String.fromCharCode(u8[i]); }
      return t || 'код ' + ptr;
    } catch (_) { return 'код ' + ptr; }
  }
  #need(op) { if (!this.#ctx) throw new CamError(op, 'Камера не подключена', [], false); return this.#ctx; }

  connect() {
    return this.#run('connect', async () => {
      if (!this.#mod) {
        const take = t => { const s = String(t).trim(); if (!s) return; if (this.#lines) this.#lines.push(s); this.onlog(s); };
        this.#mod = await initModule({ print: take, printErr: take });
      }
      this.#ctx = await new this.#mod.Context();
    }, 20000);
  }
  ops() { return this.#run('ops', () => this.#need('ops').supportedOps()); }
  config() { return this.#run('config', () => this.#need('config').configToJS()); }
  set(name, value) { return this.#run('set', () => this.#need('set').setConfigValue(name, value)); }
  preview() { return this.#run('preview', () => this.#need('preview').capturePreviewAsBlob()); }
  capture() { return this.#run('capture', () => this.#need('capture').captureImageAsFile(), 25000); }
  events() { return this.#run('events', () => this.#need('events').consumeEvents()); }
  markLost() { this.#dead = true; }
  release() { try { if (this.#ctx && !this.#dead && !this.#ctx.isDeleted()) this.#ctx.delete(); } catch (_) {} this.#ctx = null; }
}
