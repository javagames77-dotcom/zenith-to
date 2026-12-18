// Зеніт-Авто.фото — тестовая страница фотоаппарата. С сервером не связана, фото никуда не отправляет.
const VERSION = 'Canon 1';
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sec = ms => (ms / 1000).toFixed(1).replace('.', ',') + ' с';
const CHIP = { off: ['', 'не подключена'], wait: ['wa', 'подключаю'], on: ['ok', 'подключена'], lost: ['er', 'нет связи'], no: ['er', 'не поддерживается'] };

// ─── Журнал ───
let log = [];
try { log = JSON.parse(sessionStorage.getItem('ct_log') || '[]'); } catch (_) {}
function say(t) {
  const line = new Date().toLocaleTimeString('ru-RU') + '  ' + t;
  log.push(line); if (log.length > 400) log = log.slice(-400);
  try { sessionStorage.setItem('ct_log', JSON.stringify(log)); } catch (_) {}
  const el = $('log'); el.textContent = log.join('\n'); el.scrollTop = el.scrollHeight;
}

// ─── Ошибки камеры простыми словами ───
const ERR = [
  [/out of focus/i, 'Камера не смогла сфокусироваться', 'Наведите на контрастный край детали или поставьте объектив на M и снимите галочку «Автофокус»'],
  [/battery exhausted/i, 'Разряжен аккумулятор', 'Зарядите его или подключите камеру к сети'],
  [/minimum aperture/i, 'Кольцо диафрагмы стоит неправильно', 'У старого объектива поверните кольцо на самое большое число (оранжевое)'],
  [/ttl error/i, 'Камера не видит объектив', 'Снимите и поставьте объектив до щелчка, проверьте контакты'],
  [/exposure program mode/i, 'Неподходящий режим камеры', 'Поверните колесо режимов на M, A, S или P'],
  [/adjust ?fnumber/i, 'В этом режиме диафрагму менять нельзя', 'Поверните колесо режимов на M или A'],
  [/bulb/i, 'Выдержка стоит на Bulb', 'Выберите обычную выдержку, например 1/125'],
  [/no card|card error|card unformatted|store not available|store unformatted|store error/i, 'Проблема с картой памяти', 'Вставьте рабочую карту или переключите «Куда снимать» на память камеры'],
  [/card protected|read only/i, 'Карта памяти защищена от записи', 'Сдвиньте переключатель LOCK на карте'],
  [/store full/i, 'Карта памяти заполнена', 'Освободите место или вставьте другую карту'],
  [/temperature/i, 'Камера перегрелась', 'Выключите её на 10 минут'],
  [/mirror.?up/i, 'Зеркало поднято', 'Выключите и включите камеру'],
  [/fully pressed/i, 'Нажата кнопка спуска на камере', 'Отпустите кнопку'],
  [/pending unretrieved/i, 'В камере остался незабранный кадр', 'Выключите и включите камеру'],
  [/could not claim|claim interface|access denied|unable to claim|libusb_error_(access|busy)/i, 'Камеру занимает другая программа', 'На Mac закройте «Фото» и «Захват изображений». На Android закройте другие приложения камеры. Потом выключите и включите камеру'],
  [/unknown model|could not find the requested device|no such device|libusb_error_no_device/i, 'Камера не найдена', 'Проверьте кабель и что камера включена'],
  [/timeout/i, 'Камера не ответила вовремя', 'Выключите и включите камеру, проверьте кабель'],
  [/busy|i\/o in progress/i, 'Камера занята', 'Подождите пару секунд и повторите. На экране камеры не должно быть открыто меню'],
  [/invalid status/i, 'Камера сейчас не готова снимать', 'Закройте меню на камере, выключите и включите её'],
  [/hardware error/i, 'Камера сообщила о неисправности', 'Выключите её, выньте и вставьте аккумулятор'],
  [/not supported|unsupported/i, 'Камера не поддерживает эту команду', ''],
];
function explain(e) {
  const raw = [...(e.details || []), e.message || String(e)];
  // Сначала ищем точную причину в строках камеры, потом в общем тексте ошибки.
  for (const [re, title, todo] of ERR) if (raw.some(s => re.test(s))) return { title, todo, raw };
  return { title: 'Ошибка камеры', todo: 'Скопируйте журнал и пришлите его', raw };
}
function fail(what, e) {
  const x = explain(e);
  say('ОШИБКА · ' + what + ': ' + x.title + ' | ' + [...new Set(x.raw)].join(' | '));
  note(x.title, (e.fatal ? 'Обновите страницу. ' : '') + x.todo);
  if (e.fatal) { state('lost'); stopLive(); }
  return x;
}
function note(title, text, cls) {
  const m = $('msg'); m.className = 'msg ' + (cls || ''); m.hidden = !title; m.textContent = '';
  if (title) { const b = document.createElement('b'); b.textContent = title; m.append(b, text || ''); if (busy !== 'series') m.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}

// ─── Состояние ───
let cam = null, Cam = null, st = 'off', busy = false, live = false, settings = {}, shots = 0, stopSeries = false, wake = null;
function state(s) { if (s) st = s; const c = $('chip'); c.className = 'chip ' + CHIP[st][0]; c.textContent = CHIP[st][1]; buttons(); }
function buttons() {
  const on = st === 'on';
  $('connect').disabled = !Cam || st === 'wait' || on || st === 'no';
  $('join').hidden = on;
  for (const id of ['live', 'focus', 'shoot']) $(id).disabled = !on || busy;
  $('series').disabled = !on || (busy && busy !== 'series');
  $('af').disabled = $('pause').disabled = !on || busy;
  document.querySelectorAll('#sets select').forEach(x => x.disabled = !on || !!busy || x.dataset.ro === '1');
  $('focus').hidden = on && !settings.autofocusdrive;
  $('live').textContent = live ? 'Выключить экран' : 'Включить экран';
}
async function exclusive(kind, fn) { if (busy) return; busy = kind; buttons(); try { return await fn(); } finally { busy = false; buttons(); } }

// ─── Подключение ───
async function connect(ask) {
  note('');
  try { if (ask) await Cam.pick(); }
  catch (e) {
    if (e.name === 'NotFoundError') { say('Камера в окне не выбрана'); note('Камера не выбрана', 'Если её не было в списке, проверьте кабель и что камера включена.', 'wa'); }
    else fail('выбор камеры', e);
    return;
  }
  state('wait');
  try {
    const dev = (await Cam.known())[0];
    if (!cam) {
      cam = new Cam();
      cam.onlog = s => say('камера: ' + s);
      cam.onslow = (op, ms) => say('Камера не отвечает уже ' + ms / 1000 + ' с (' + op + ')');
    }
    const t = performance.now();
    await cam.connect();
    const ops = await cam.ops();
    say('Подключено: ' + (dev ? dev.productName || 'камера' : 'камера') + ' за ' + sec(performance.now() - t)
      + ' · снимок: ' + (ops.captureImage ? 'да' : 'нет') + ', живой экран: ' + (ops.capturePreview ? 'да' : 'нет'));
    await readSettings(true);
    // Библиотека показывает «автофокус включён», но пока его не записать явно, снимает без него.
    await setAf(true);
    state('on'); keepAwake();
  } catch (e) { fail('подключение', e); state(e.fatal ? 'lost' : 'off'); }
}
async function keepAwake() { try { wake = navigator.wakeLock && await navigator.wakeLock.request('screen'); } catch (_) {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && st === 'on') keepAwake(); });

// ─── Настройки ───
const SETS = [
  ['iso', ['iso'], 'ISO'], ['tv', ['shutterspeed', 'shutterspeed2'], 'Выдержка'], ['av', ['f-number', 'aperture'], 'Диафрагма'],
  ['wb', ['whitebalance'], 'Баланс белого'], ['quality', ['imagequality', 'imageformat'], 'Качество'], ['size', ['imagesize'], 'Размер кадра'],
  ['target', ['capturetarget'], 'Куда снимать'], ['mode', ['expprogram', 'autoexposuremode'], 'Режим камеры'], ['fmode', ['focusmode'], 'Фокус'], ['bat', ['batterylevel'], 'Аккумулятор'],
];
const RU = { 'Internal RAM': 'Память камеры', 'Memory card': 'Карта памяти', Automatic: 'Авто', Auto: 'Авто', Daylight: 'Солнце', Fluorescent: 'Люминесцентный', Tungsten: 'Лампа накаливания', Flash: 'Вспышка', Cloudy: 'Облачно', Shade: 'Тень', Preset: 'По образцу', Manual: 'Ручной', 'JPEG Basic': 'JPEG низкое', 'JPEG Normal': 'JPEG среднее', 'JPEG Fine': 'JPEG высокое', 'NEF (Raw)': 'RAW' };
const READONLY = ['mode', 'fmode', 'bat'];
function flat(node, out = {}) { if (node.children) for (const k in node.children) flat(node.children[k], out); else out[node.name] = node; return out; }
function human(key, v) {
  if (key === 'tv') { const n = parseFloat(v); if (/^[\d.]+s?$/.test(v) && n > 0) return n < 0.3 ? '1/' + Math.round(1 / n) : String(+n.toFixed(1)).replace('.', ',') + ' с'; }
  return RU[v] || v;
}
async function readSettings(first) {
  settings = flat(await cam.config());
  const box = $('sets'); box.textContent = ''; const brief = [];
  for (const [key, names, label] of SETS) {
    const c = names.map(n => settings[n]).find(Boolean); if (!c) continue;
    const l = document.createElement('label'); l.textContent = label; l.htmlFor = 's-' + key;
    brief.push(label + ' ' + human(key, String(c.value)));
    let el;
    if (c.choices && c.choices.length && !READONLY.includes(key)) {
      el = document.createElement('select');
      const list = c.choices.includes(c.value) ? c.choices : [c.value, ...c.choices];
      for (const v of list) { const o = new Option(human(key, v), v); el.add(o); }
      el.value = c.value; if (c.readonly) el.dataset.ro = '1';
      el.onchange = () => change(c, key, label, el.value);
    } else { el = document.createElement('output'); el.textContent = human(key, String(c.value)); }
    el.id = 's-' + key; box.append(l, el);
  }
  if (!box.children.length) box.textContent = 'Камера не отдала настройки';
  if (first) say('Настройки: ' + brief.join(', '));
  buttons();
}
async function change(c, key, label, v) {
  await exclusive('set', async () => {
    note('');
    try { await cam.set(c.name, v); say(label + ' → ' + human(key, v)); await sleep(500); }
    catch (e) { fail('настройка «' + label + '»', e); }
    try { if (cam.connected) await readSettings(); } catch (e) { fail('чтение настроек', e); }
  });
}
async function setAf(quiet) {
  const a = settings.autofocus; if (!a) return;
  const v = $('af').checked ? 'On' : 'Off';
  try { await cam.set('autofocus', v); if (!quiet) say('Автофокус перед снимком: ' + ($('af').checked ? 'да' : 'нет')); }
  catch (e) { fail('автофокус', e); }
}

// ─── Живой экран ───
let loopOn = false, hold = false;
function stopLive(text) { live = false; $('fps').hidden = true; $('cvtext').hidden = false; $('cvtext').textContent = text || 'Живой экран выключен'; buttons(); }
async function loop() {
  if (loopOn) return; loopOn = true;
  const cv = $('cv'), cx = cv.getContext('2d'); let n = 0, t = performance.now(), bad = 0, first = true;
  const t0 = t;
  while (live && cam.connected) {
    if (hold) { await sleep(50); n = 0; t = performance.now(); continue; }
    try {
      const bmp = await createImageBitmap(await cam.preview());
      if (cv.width !== bmp.width || cv.height !== bmp.height) { cv.width = bmp.width; cv.height = bmp.height; }
      cx.drawImage(bmp, 0, 0); bad = 0;
      if (first) { first = false; $('cvtext').hidden = true; say('Живой экран: ' + bmp.width + '×' + bmp.height + ', первый кадр за ' + sec(performance.now() - t0)); }
      bmp.close(); n++;
      const now = performance.now();
      if (now - t >= 2000) { $('fps').hidden = false; $('fps').textContent = (n * 1000 / (now - t)).toFixed(0) + ' кадров/с'; n = 0; t = now; }
    } catch (e) {
      if (!live || hold) continue;
      bad++;
      if (e.fatal || e.name !== 'CamError' || bad >= 3) { fail('живой экран', e); stopLive('Живой экран не включился. Причина — вверху страницы'); break; }
      await sleep(400);
    }
    await new Promise(r => setTimeout(r, 0));
  }
  if ($('fps').textContent) say('Живой экран остановлен, скорость была ' + $('fps').textContent);
  $('fps').textContent = ''; loopOn = false;
}
async function viewfinder(on) { if (settings.viewfinder) await cam.set('viewfinder', on); }
async function toggleLive() {
  note('');
  if (!live) { live = true; $('cvtext').textContent = 'Включаю…'; buttons(); loop(); return; }
  stopLive();
  await exclusive('live', async () => { try { await viewfinder(false); } catch (e) { fail('выключение экрана', e); } });
}

// ─── Съёмка ───
async function oneShot() {
  const dim = live && $('pause').checked;
  if (live) hold = true;
  try {
    if (dim) await viewfinder(false);
    const t = performance.now();
    const file = await cam.capture();
    return { file, ms: performance.now() - t };
  } finally { hold = false; }
}
async function show({ file, ms }) {
  if (!shots) $('shots').textContent = '';
  shots++; $('cnt').textContent = '· ' + shots;
  let size = '';
  try { const b = await createImageBitmap(file); size = b.width + '×' + b.height; b.close(); } catch (_) {}
  const url = URL.createObjectURL(file), mb = (file.size / 1048576).toFixed(1).replace('.', ',') + ' МБ';
  const d = document.createElement('div'); d.className = 'shot';
  const name = 'test_' + String(shots).padStart(2, '0') + '.' + (file.name.split('.').pop() || 'jpg').toLowerCase();
  if (size) { const i = new Image(); i.src = url; i.alt = 'Снимок ' + shots; d.append(i); }
  const p = document.createElement('div'); p.textContent = '№ ' + shots + ' · ' + (size || 'не JPEG') + ' · ' + mb + ' · ' + sec(ms) + ' ';
  const a = document.createElement('a'); a.href = url; a.download = name; a.textContent = 'Скачать'; p.append(a); d.append(p);
  $('shots').prepend(d);
  while ($('shots').children.length > 30) { const x = $('shots').lastChild; URL.revokeObjectURL(x.querySelector('a').href); x.remove(); }
  say('Снимок ' + shots + ': ' + (size || file.type) + ', ' + mb + ', ' + sec(ms));
  if (!size) note('Снимок пришёл не в JPEG', 'В настройках «Качество» выберите JPEG высокое.', 'wa');
}
async function shoot() {
  note(''); $('result').hidden = true;
  await exclusive('shoot', async () => { try { await show(await oneShot()); } catch (e) { fail('снимок', e); } });
}
async function series() {
  if (busy === 'series') { stopSeries = true; return; }
  note(''); stopSeries = false; const r = $('result'); r.hidden = false; r.className = 'msg ok';
  await exclusive('series', async () => {
    $('series').textContent = 'Остановить серию'; $('series').disabled = false;
    let ok = 0, bad = 0, row = 0, done = 0; const ms = [];
    for (let i = 1; i <= 10 && !stopSeries; i++) {
      r.textContent = 'Снимаю ' + i + ' из 10…'; done = i;
      try { const s = await oneShot(); ms.push(s.ms); ok++; row = 0; await show(s); }
      catch (e) { bad++; row++; fail('снимок ' + i + ' из серии', e); if (e.fatal || row >= 3) break; await sleep(1000); }
    }
    const avg = ms.length ? ', в среднем ' + sec(ms.reduce((a, b) => a + b, 0) / ms.length) + ' на кадр' : '';
    const text = 'Серия: получилось ' + ok + ' из ' + done + (bad ? ', ошибок ' + bad : '') + avg;
    r.textContent = text; r.className = 'msg ' + (bad ? 'wa' : 'ok'); say(text);
    $('series').textContent = 'Серия 10 кадров';
  });
}

// ─── Кнопки ───
$('connect').onclick = () => connect(true);
$('live').onclick = toggleLive; $('shoot').onclick = shoot; $('series').onclick = series;
$('af').onchange = () => exclusive('set', () => setAf());
$('focus').onclick = () => { note(''); exclusive('focus', async () => { try { await cam.set('autofocusdrive', true); say('Фокус: команда выполнена'); } catch (e) { fail('фокус', e); } }); };
$('clear').onclick = () => { log = []; say('Журнал очищен'); };
$('copy').onclick = async () => {
  const t = report(); const b = $('copy');
  try { await navigator.clipboard.writeText(t); b.textContent = 'Скопировано'; }
  catch (_) { getSelection().selectAllChildren($('log')); b.textContent = 'Выделено, скопируйте'; }
  setTimeout(() => b.textContent = 'Скопировать журнал', 2500);
};
function report() { return 'Тест камеры ' + VERSION + '\n' + navigator.userAgent + '\nИзоляция: ' + crossOriginIsolated + ', USB: ' + !!navigator.usb + '\n\n' + log.join('\n'); }

// ─── Запуск ───
async function start() {
  say('Страница открыта, версия ' + VERSION);
  if (!navigator.usb) {
    state('no'); say('В этом браузере нет доступа к USB');
    note('Этот браузер не умеет работать с USB', 'Откройте страницу в Google Chrome на Android или на компьютере. iPhone и Safari не подходят.'); return;
  }
  if (!crossOriginIsolated) {
    // Первый заход: ставим service worker и один раз перезагружаемся, чтобы заголовки подействовали.
    let tries = 0; try { tries = +sessionStorage.getItem('ct_coi') || 0; } catch (_) {}
    try {
      if (tries >= 3) throw new Error('заголовки не подействовали');
      await navigator.serviceWorker.register('./coi-sw.js');
      await navigator.serviceWorker.ready;
      for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await sleep(100);
      sessionStorage.setItem('ct_coi', tries + 1);
      location.reload();
    } catch (e) {
      state('no'); say('Страница не подготовлена: ' + e.message);
      note('Страница не смогла подготовиться', 'Откройте её в обычной вкладке Chrome (не инкогнито), по адресу https.');
    }
    return;
  }
  try { sessionStorage.removeItem('ct_coi'); } catch (_) {}
  try { Cam = (await import('./camera.js?v=1')).PhotoCamera; }
  catch (e) { state('no'); say('Не загрузился модуль камеры: ' + e.message); note('Не загрузился модуль камеры', 'Проверьте, что папка canon-test загружена целиком, вместе с lib.'); return; }
  state('off');
  navigator.usb.addEventListener('disconnect', () => {
    if (st === 'off') return;
    say('USB отключён'); if (cam) cam.markLost(); state('lost'); stopLive();
    note('Камера отключилась', 'Проверьте кабель и включите камеру. Страница подключится сама.');
  });
  navigator.usb.addEventListener('connect', async () => {
    if (st !== 'lost') return;
    say('USB снова подключён, обновляю страницу'); await sleep(1500); location.reload();
  });
  addEventListener('pagehide', () => { live = false; if (cam) cam.release(); });
  if ((await Cam.known()).length) { say('Камера уже разрешена, подключаюсь'); connect(false); }
}
$('log').textContent = log.join('\n'); state('off'); $('connect').disabled = true; start();
