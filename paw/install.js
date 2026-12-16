/*
 * PWA Android Installer — модуль установки PWA «в одну кнопку».
 *
 * Подключение:
 *   <script src="install.js"></script>
 *   PWAInstaller.init({ onChange: state => render(state) });
 *
 * Состояния (state.mode):
 *   'installed'  — уже открыто как установленное приложение (иконка на экране)
 *   'checking'   — ждём событие от браузера (до 1.8 с)
 *   'prompt'     — можно показать большую кнопку «Установить» → PWAInstaller.install()
 *   'done'       — пользователь согласился, приложение ставится / поставлено
 *   'open-icon'  — Chrome, но окна установки нет (скорее всего уже установлено)
 *   'to-chrome'  — открыто во встроенном браузере (Viber, Telegram, Firefox…) → кнопка «Открыть в Chrome»
 *   'menu'       — Chrome на телефоне нет → подсказка «⋮ → Установить / Добавить на главный экран»
 *   'ios'        — iPhone/iPad: только ручная установка через «Поделиться → На экран Домой»
 *   'ios-inapp'  — iPhone, но не Safari → «Откройте в Safari»
 *   'desktop'    — компьютер: установка не нужна (или Chrome/Edge покажут свою кнопку в адресной строке)
 */
(function () {
  const UA = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(UA);
  // браузеры, которые сами ставить PWA не умеют (встроенные в приложения, Firefox и т. п.)
  const inApp = /; wv\)|FB_IAB|FBAV|Instagram|Viber|Telegram|Line\//.test(UA);
  const isChrome = isAndroid && /Chrome\/\d/.test(UA) && !inApp &&
    !/EdgA|OPR|SamsungBrowser|YaBrowser|Firefox|MiuiBrowser|HeyTap|UCBrowser/.test(UA);
  const iosInApp = isIOS && (/FBAN|FBAV|Instagram|Line\/|Telegram|Viber|GSA\//.test(UA) || !/Safari\//.test(UA));
  const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const params = new URLSearchParams(location.search);

  let evt = null, installed = false, waited = false, onChange = () => {};

  function mode() {
    if (standalone()) return 'installed';
    if (isIOS) return iosInApp ? 'ios-inapp' : 'ios';
    if (!isAndroid) return 'desktop';
    if (installed) return 'done';
    // Зеніт-Авто.фото: фотоаппарат по USB надёжнее работает в Chrome, поэтому из других браузеров ведём в него
    const noChrome = !!params.get('nochrome');
    if (!isChrome && !noChrome) return 'to-chrome';
    if (evt) return 'prompt';
    if (!waited) return 'checking';
    return noChrome ? 'menu' : 'open-icon';
  }
  const emit = () => onChange({ mode: mode(), isIOS, isAndroid, isChrome });

  // Chrome / Samsung / Edge / Opera присылают это событие, если сайт можно установить
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); evt = e; emit(); });
  window.addEventListener('appinstalled', () => { installed = true; evt = null; emit(); });

  // Ссылка «открыть эту же страницу в Chrome». Если Chrome нет — Android вернёт сюда с ?nochrome=1
  function chromeUrl() {
    const back = new URL(location.href); back.searchParams.set('nochrome', '1');
    return 'intent://' + location.host + location.pathname + location.search +
      '#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=' + encodeURIComponent(back.href) + ';end';
  }

  // Показать системное окно установки. Вызывать ТОЛЬКО из обработчика клика.
  async function install() {
    if (!evt) return false;
    const e = evt; e.prompt();
    try {
      const c = await e.userChoice;
      if (c && c.outcome === 'accepted') { installed = true; evt = null; emit(); return true; }
    } catch (x) {}
    return false;
  }

  function copyLink() {
    const url = location.href.replace(/[?&]nochrome=1/, '');
    if (navigator.clipboard) return navigator.clipboard.writeText(url);
    const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select();
    document.execCommand('copy'); t.remove(); return Promise.resolve();
  }

  window.PWAInstaller = {
    init(opts) {
      onChange = (opts && opts.onChange) || onChange;
      setTimeout(() => { waited = true; emit(); }, (opts && opts.waitMs) || 1800);
      emit();
    },
    install, chromeUrl, copyLink, mode
  };
})();
