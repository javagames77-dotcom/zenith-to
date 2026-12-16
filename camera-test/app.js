// Зеніт-Авто.фото — тест 2: снимаем кнопкой на фотоаппарате, кадры сами приходят на страницу.
// С сервером не связана, фото никуда не отправляет и с карты не удаляет.
import { NikonTether } from './nikon.js?v=1';
const VERSION = 'т2', $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
const num = (n, d = 1) => n.toFixed(d).replace('.', ','), sec = ms => num(ms / 1000) + ' с', mb = b => num(b / 1048576) + ' МБ';
let log = [], cam = null, busy = false, count = 0, times = [];
function say(t) { log.push(new Date().toLocaleTimeString('ru-RU') + '  ' + t); log = log.slice(-400); $('log').textContent = log.join('\n'); $('log').scrollTop = 1e9; }
function line(cls, text, small) { $('line').className = 'camline ' + cls; $('lt').textContent = text; $('ls').textContent = small; }
function note(t, s) { $('msg').hidden = !t; $('mt').textContent = t || ''; $('ms').textContent = s || ''; }
const WHY = {
  claim: ['Камеру занимает другая программа', 'Закройте вкладку с прошлым тестом и программу «Фото». Потом выключите и включите камеру.'],
  open: ['Нет разрешения на камеру', 'Выдерните и вставьте кабель. На Android на вопрос о доступе к камере нажмите «ОК».'],
  session: ['Камера не отвечает', 'Выключите и включите камеру.'], timeout: ['Камера не отвечает', 'Выключите и включите камеру, проверьте кабель.'],
};
async function prepare(file) {   // как в приложении: 2400 по длинной стороне, JPEG 0,9
  const t = performance.now(), b = await createImageBitmap(file), k = Math.min(1, 2400 / Math.max(b.width, b.height));
  const c = document.createElement('canvas'); c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(b, 0, 0, c.width, c.height);
  const size = b.width + '×' + b.height; b.close();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9)); if (!blob) throw new Error('не удалось уменьшить');
  return { blob, size, out: c.width + '×' + c.height, ms: performance.now() - t };
}
async function photo(file, { ms, how }) {
  const p = await prepare(file); count++; times.push(ms);
  const url = URL.createObjectURL(p.blob);
  $('wait').hidden = true; $('last').hidden = false; $('limg').src = url; $('lcap').textContent = 'Последний кадр · № ' + count;
  $('cnt').textContent = count; $('avg').textContent = 'передача в среднем ' + sec(times.reduce((a, b) => a + b, 0) / times.length);
  const a = document.createElement('a'); a.className = 'ph'; a.href = URL.createObjectURL(file); a.download = file.name; a.title = 'Скачать оригинал ' + file.name;
  const i = new Image(); i.src = url; i.alt = 'Кадр ' + count; const n = document.createElement('span'); n.textContent = count; a.append(i, n); $('grid').prepend(a);
  while ($('grid').children.length > 20) { const z = $('grid').lastChild; URL.revokeObjectURL(z.href); URL.revokeObjectURL(z.querySelector('img').src); z.remove(); }
  line('', cam ? cam.model : 'Nikon', 'готов'); if (navigator.vibrate) navigator.vibrate(30);
  say('Кадр ' + count + ': ' + file.name + ', ' + p.size + ', ' + mb(file.size) + ', передача ' + sec(ms) + ', для сайта ' + p.out + ' ' + mb(p.blob.size) + ' за ' + sec(p.ms) + ' (' + how + ')');
}
async function connect(dev) {
  if (busy) return; busy = true; $('btn').hidden = true; note(''); line('wa', 'Подключаю фотоаппарат', '');
  let err;
  for (let n = 1; n <= 3; n++) {            // сразу после включения камера может быть ещё не готова
    cam = new NikonTether(dev);
    cam.onlog = say; cam.onphoto = photo; cam.onstart = name => line('wa', cam.model, 'получаю кадр…');
    cam.onskip = name => { line('', cam.model, 'готов'); note('Файл ' + name + ' не добавлен', 'Приложение принимает только JPEG. В меню камеры выберите качество JPEG.'); };
    try { const t = performance.now(); const m = await cam.connect(); say('Подключено: ' + m + ' за ' + sec(performance.now() - t)); err = null; break; }
    catch (e) { err = e; say('Попытка ' + n + ': ' + (e.kind || e.name) + ' · ' + e.message); if (!(await NikonTether.known()).includes(dev)) break; await sleep(1200); }
  }
  busy = false;
  if (err) { cam = null; const w = WHY[err.kind] || ['Не удалось подключить камеру', 'Скопируйте журнал и пришлите его.']; line('er', 'Нет связи с камерой', ''); note(w[0], w[1]); $('btn').hidden = false; return; }
  line('', cam.model, 'готов'); $('wt').textContent = 'Снимайте кнопкой на фотоаппарате'; awake();
  const mine = cam;
  mine.watch().then(() => {}, e => { say('Связь потеряна: ' + e.message); }).then(async () => {
    if (cam !== mine) return; cam = null; line('wa', 'Нет связи с камерой', 'проверьте кабель'); $('btn').hidden = false;
    // Кабель на месте, но обмен сорвался — пробуем сами
    await sleep(1500); if (!cam && !busy) { const d = (await NikonTether.known())[0]; if (d) connect(d); }
  });
}
async function awake() { try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch (_) {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && cam) awake(); });
$('btn').onclick = async () => {
  try { await connect(await NikonTether.pick()); }
  catch (e) { if (e.name === 'NotFoundError') note('Камера не выбрана', 'Если её нет в списке, проверьте кабель и что камера включена.'); else { say(e.name + ': ' + e.message); note('Не удалось открыть список камер', e.message); } }
};
$('copy').onclick = async () => {
  const t = 'Тест камеры ' + VERSION + '\n' + navigator.userAgent + '\n\n' + log.join('\n');
  try { await navigator.clipboard.writeText(t); $('copy').textContent = 'Скопировано'; } catch (_) { getSelection().selectAllChildren($('log')); $('copy').textContent = 'Выделено, скопируйте'; }
  setTimeout(() => $('copy').textContent = 'Скопировать журнал', 2500);
};
(async () => {
  say('Страница открыта, версия ' + VERSION);
  if (!NikonTether.supported()) { line('er', 'Браузер не подходит', ''); note('Этот браузер не умеет работать с USB', 'Откройте страницу в Google Chrome на Android или на компьютере.'); return; }
  navigator.usb.addEventListener('connect', async e => { if (e.device && e.device.vendorId !== 0x04b0) return; say('Кабель вставлен'); await sleep(800); const d = (await NikonTether.known())[0]; if (d && !cam) connect(d); });
  navigator.usb.addEventListener('disconnect', () => { if (cam) { say('Кабель выдернут или камера выключена'); line('wa', 'Нет связи с камерой', 'проверьте кабель'); } });
  addEventListener('pagehide', () => { if (cam) cam.stop(); });
  const d = (await NikonTether.known())[0];
  if (d) connect(d); else { line('wa', 'Фотоаппарат не подключён', ''); $('btn').hidden = false; }
})();
