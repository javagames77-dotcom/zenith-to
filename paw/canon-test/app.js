// Зеніт-Авто.фото — проверка Canon по USB. С сервером не связана, фото никуда не отправляет и с карты не удаляет.
(function () {
  'use strict';
  var VERSION = 'Canon 2', $ = function (id) { return document.getElementById(id); }, sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var num = function (n) { return n.toFixed(1).replace('.', ','); }, sec = function (ms) { return num(ms / 1000) + ' с'; }, mb = function (b) { return num(b / 1048576) + ' МБ'; };
  var log = [], cam = null, busy = false, count = 0, times = [], far = false, shooting = false, fr = 0, frT = 0;
  function say(t) { log.push(new Date().toLocaleTimeString('ru-RU') + '  ' + t); if (log.length > 400) log.shift(); $('log').textContent = log.join('\n'); $('log').scrollTop = 1e9; }
  function line(cls, a, b) { $('line').className = 'camline ' + cls; $('lt').textContent = a; $('ls').textContent = b || ''; }
  function note(t, s) { $('msg').hidden = !t; $('mt').textContent = t || ''; $('ms').textContent = s || ''; }
  var WHY = {
    claim: ['Камеру занимает другая программа', 'Закройте другие вкладки с камерой. На Mac мешает служба ptpcamerad. Потом выключите и включите камеру.'],
    open: ['Нет разрешения на камеру', 'Выдерните и вставьте кабель. На вопрос о доступе к камере нажмите «ОК».'],
    usbmode: ['В камере включён другой режим USB', 'Меню камеры → Choose USB connection app → Photo Import/Remote Control. Потом вставьте кабель заново.'],
    session: ['Камера не отвечает', 'Выключите и включите камеру.'], timeout: ['Камера не отвечает', 'Выключите и включите камеру, проверьте кабель.'], io: ['Связь оборвалась', 'Проверьте кабель и переходник.'],
    focus: ['Кадра нет', 'Скорее всего, камера не сфокусировалась. Наведите на контрастный край и повторите.'], shot: ['Камера не сняла', 'Закройте меню на камере и повторите.'], live: ['Живой экран не включился', 'Выключите и включите камеру. Колесо режимов поставьте на P.']
  };
  function fail(what, e) { var w = WHY[e.kind] || ['Ошибка', 'Пришлите журнал.']; say('ОШИБКА · ' + what + ': ' + (e.kind || e.name) + ' · ' + e.message); note(w[0], w[1]); }
  function ui() {
    $('modes').hidden = !cam || !cam.canRemote(); $('m0').setAttribute('aria-pressed', String(!far)); $('m1').setAttribute('aria-pressed', String(far));
    $('shoot').hidden = $('series').hidden = !cam || !far; $('shoot').disabled = $('series').disabled = shooting; $('m0').disabled = $('m1').disabled = shooting;
    $('view').hidden = !far || !cam; $('wait').hidden = (far && !!cam) || count > 0;
  }
  async function prepare(file) {
    var t = Date.now(), b = await createImageBitmap(file), k = Math.min(1, 2400 / Math.max(b.width, b.height)), c = document.createElement('canvas'), size = b.width + '×' + b.height;
    c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); var x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(b, 0, 0, c.width, c.height); b.close();
    var blob = await new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.9); }); if (!blob) throw new Error('не удалось уменьшить');
    return { blob: blob, size: size, out: c.width + '×' + c.height, ms: Date.now() - t };
  }
  async function photo(file, i) {
    var p = await prepare(file), url = URL.createObjectURL(p.blob), a = document.createElement('a'), im = new Image(), s = document.createElement('span'); count++; times.push(i.ms);
    $('last').hidden = false; $('limg').src = url; $('lcap').textContent = 'Последний кадр · № ' + count; $('cnt').textContent = count;
    $('avg').textContent = 'передача в среднем ' + sec(times.reduce(function (x, y) { return x + y; }, 0) / times.length);
    a.className = 'ph'; a.href = URL.createObjectURL(file); a.download = file.name; im.src = url; im.alt = 'Кадр ' + count; s.textContent = count; a.appendChild(im); a.appendChild(s); $('grid').insertBefore(a, $('grid').firstChild);
    while ($('grid').children.length > 12) { var z = $('grid').lastChild; URL.revokeObjectURL(z.href); z.remove(); }
    line('', cam ? cam.model : 'Canon', 'готов'); ui();
    say('Кадр ' + count + ': ' + file.name + ', ' + p.size + ', ' + mb(file.size) + ', передача ' + sec(i.ms) + ', для сайта ' + p.out + ' ' + mb(p.blob.size) + ' за ' + sec(p.ms) + ' (' + i.how + ')');
  }
  async function frame(blob) {
    var b = await createImageBitmap(blob), c = $('cv'); if (c.width !== b.width) { c.width = b.width; c.height = b.height; say('Размер живого экрана ' + b.width + '×' + b.height); }
    c.getContext('2d').drawImage(b, 0, 0); b.close(); fr++; var t = Date.now(); if (t - frT > 3000) { if (frT) $('fps').textContent = Math.round(fr * 1000 / (t - frT)) + ' кадров/с'; fr = 0; frT = t; }
  }
  async function connect(dev) {
    if (busy || cam) return; busy = true; $('btn').hidden = true; note(''); line('wa', 'Подключаю фотоаппарат');
    var err = null, c, n;
    for (n = 1; n <= 3; n++) {
      c = new CanonTether(dev); c.onlog = say; c.onphoto = photo; c.onframe = frame; c.onstart = function () { line('wa', c.model, 'получаю кадр…'); };
      c.onskip = function (name) { line('', c.model, 'готов'); note('Файл ' + name + ' не добавлен', 'Нужен JPEG. Выберите это качество в меню камеры.'); };
      try { var t = Date.now(), m = await c.connect(); say('Подключено: ' + m + ' за ' + sec(Date.now() - t)); err = null; break; }
      catch (e) { err = e; say('Попытка ' + n + ': ' + (e.kind || e.name) + ' · ' + e.message); if (e.kind === 'usbmode') break; await sleep(1200); }
    }
    busy = false;
    if (err) { line('er', 'Нет связи с камерой'); fail('подключение', err); $('btn').hidden = false; ui(); return; }
    cam = c; line('', cam.model, 'готов'); $('wt').textContent = 'Снимайте кнопкой на фотоаппарате'; ui(); if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(function () {});
    c.watch().catch(function (e) { say('Связь потеряна: ' + e.message); }).then(async function () {
      if (cam !== c) return; cam = null; far = false; shooting = false; line('wa', 'Нет связи с камерой', 'проверьте кабель'); $('btn').hidden = false; ui(); await sleep(1500);
      var d = (await CanonTether.known())[0]; if (d) connect(d);
    });
  }
  async function mode(on) {
    if (!cam || shooting || far === on) return; note(''); shooting = true; far = on; frT = 0; fr = 0; $('fps').textContent = on ? 'включаю…' : ''; ui();
    try { await cam.remote(on); } catch (e) { far = false; fail(on ? 'живой экран' : 'выключение экрана', e); }
    shooting = false; ui();
  }
  async function shoot(n) {
    if (!cam || shooting) return; shooting = true; note(''); ui(); var ok = 0, i, c = cam;
    for (i = 1; i <= n && cam === c; i++) { $('shoot').textContent = n > 1 ? 'Снимаю ' + i + ' из ' + n : 'Снимаю…'; try { await c.shoot(); ok++; } catch (e) { fail('снимок', e); } }
    if (n > 1) say('Серия: ' + ok + ' из ' + n); shooting = false; $('shoot').textContent = 'Снять'; ui();
  }
  $('m0').onclick = function () { mode(false); }; $('m1').onclick = function () { mode(true); }; $('shoot').onclick = function () { shoot(1); }; $('series').onclick = function () { shoot(10); };
  $('btn').onclick = async function () { try { await connect(await CanonTether.pick()); } catch (e) { if (e.name === 'NotFoundError') note('Камера не выбрана', 'Если её нет в списке, проверьте кабель, переходник OTG и что камера включена.'); else fail('выбор камеры', e); } };
  $('copy').onclick = function () {
    var t = 'Тест ' + VERSION + '\n' + navigator.userAgent + '\n\n' + log.join('\n'), b = $('copy'), hand = function () { getSelection().selectAllChildren($('log')); b.textContent = 'Выделено, скопируйте'; };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { b.textContent = 'Скопировано'; }, hand); else hand();
    setTimeout(function () { b.textContent = 'Скопировать журнал'; }, 2500);
  };
  (async function () {
    var v = (navigator.userAgent.match(/Chrome\/(\d+)/) || [])[1], a = (navigator.userAgent.match(/Android [\d.]+/) || [])[0] || navigator.platform;
    say('Версия ' + VERSION + ' · Chrome ' + v + ' · ' + a + ' · ' + screen.width + '×' + screen.height);
    if (navigator.serviceWorker) navigator.serviceWorker.getRegistrations().then(function (r) { r.forEach(function (x) { if (/canon-test\/$/.test(x.scope)) x.unregister(); }); }).catch(function () {});
    if (!navigator.usb) { line('er', 'Браузер не подходит'); note('Этот браузер не умеет работать с USB', 'Откройте страницу в Google Chrome.'); return; }
    if (!window.CanonTether) { line('er', 'Не загрузился модуль камеры'); note('Старый Chrome или папка загружена не целиком', 'Пришлите фото этого экрана.'); return; }
    navigator.usb.addEventListener('connect', async function (e) { if (e.device && e.device.vendorId !== 0x04a9) return; say('Кабель вставлен'); await sleep(800); var d = (await CanonTether.known())[0]; if (d) connect(d); });
    navigator.usb.addEventListener('disconnect', function (e) { if (cam) { say('Кабель выдернут или камера выключена'); cam.lost(e.device); } });
    addEventListener('pagehide', function () { if (cam) cam.stop(); });
    var d = (await CanonTether.known())[0]; if (d) connect(d); else { line('wa', 'Фотоаппарат не подключён'); $('btn').hidden = false; }
  })().catch(function (e) { say('Запуск: ' + e.message); });
})();
