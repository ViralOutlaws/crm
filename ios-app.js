/* iOS-Entwurf: Tab-Leiste, Sheets, Demo-Daten. Nur optisch auf dem Handy. */
(function () {
  const params = new URLSearchParams(location.search);
  const demo = params.get('demo') === 'ios';
  window.__VO_IOS_DEMO = demo;
  if (demo) document.documentElement.classList.add('ios-demo');

  function standalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  if (standalone()) document.documentElement.classList.add('standalone');

  function isPhone() { return window.matchMedia('(max-width:768px)').matches; }

  const TABS = { dashboard: 'start', contacts: 'leads', outreach: 'postfach', kanban: 'aufgaben' };

  const MORE_ITEMS = [
    { page: 'kalender', label: 'Kalender', icon: '📅' },
    { page: 'pipeline', label: 'Pipeline', icon: '🧲' },
    { page: 'angebote', label: 'Angebote', icon: '📋' },
    { page: 'rechnungen', label: 'Rechnungen', icon: '🧾' },
    { page: 'outreach', label: 'Outreach', icon: '✉', tab: 'ziele' },
    { page: 'ziele', label: 'Ziele & MRR', icon: '🎯' },
    { page: 'reporting', label: 'Reporting', icon: '📑' },
    { page: 'roi', label: 'ROI-Tracker', icon: '📈' },
    { page: 'settings', label: 'Einstellungen', icon: '⚙' },
  ];

  function svg(name) {
    return typeof voSvg === 'function' ? voSvg(name, 22) : '';
  }

  function injectChrome() {
    if (!document.getElementById('ios-status')) {
      const bar = document.createElement('div');
      bar.id = 'ios-status';
      bar.innerHTML = '<span class="clock">9:41</span><span class="icons">●●●●&nbsp;☐</span>';
      document.body.prepend(bar);
    }
    if (!document.getElementById('ios-home')) {
      const home = document.createElement('div');
      home.id = 'ios-home';
      document.body.appendChild(home);
    }
    if (!document.getElementById('ios-more')) {
      const more = document.createElement('div');
      more.id = 'ios-more';
      more.onclick = function (e) { if (e.target === more) closeMore(); };
      more.innerHTML = '<div class="ios-sheet" role="dialog" aria-label="Weitere Seiten">'
        + '<div class="grab"></div><h3>Mehr</h3><div id="ios-more-rows"></div>'
        + '<p class="ios-hint">Auf dem iPhone: Teilen-Symbol in Safari tippen und „Zum Home-Bildschirm“ wählen. Danach öffnet sich das CRM im Vollbild, ohne Safari-Leiste.</p>'
        + '</div>';
      document.body.appendChild(more);
    }
    if (!document.getElementById('ios-ptr')) {
      const ptr = document.createElement('div');
      ptr.id = 'ios-ptr';
      ptr.innerHTML = '<div class="dot"></div>';
      const main = document.getElementById('main-content');
      if (main) {
        main.style.position = main.style.position || 'relative';
        main.prepend(ptr);
      }
    }
  }

  function paintMore() {
    const box = document.getElementById('ios-more-rows');
    if (!box) return;
    const rows = MORE_ITEMS.map((it) => (
      '<button type="button" class="ios-row" data-page="' + it.page + '"'
      + (it.tab ? ' data-tab="' + it.tab + '"' : '') + '>'
      + '<span class="ico">' + it.icon + '</span>' + it.label + '</button>'
    )).join('');
    const extras = ''
      + '<button type="button" class="ios-row" id="ios-more-search"><span class="ico">🔍</span>Suche</button>'
      + '<button type="button" class="ios-row" id="ios-more-theme"><span class="ico">◐</span>Darstellung wechseln</button>'
      + (demo ? '' : '<button type="button" class="ios-row" id="ios-more-logout"><span class="ico">⏻</span>Abmelden</button>');
    box.innerHTML = rows + extras;
    box.querySelectorAll('.ios-row[data-page]').forEach((btn) => {
      btn.onclick = function () {
        closeMore();
        const page = btn.getAttribute('data-page');
        const tab = btn.getAttribute('data-tab');
        if (page === 'outreach' && typeof window.outreachOpen === 'function') window.outreachOpen(tab || 'ziele');
        else if (typeof showPage === 'function') showPage(page);
      };
    });
    const search = document.getElementById('ios-more-search');
    if (search) search.onclick = function () { closeMore(); if (typeof openGlobalSearch === 'function') openGlobalSearch(); };
    const theme = document.getElementById('ios-more-theme');
    if (theme) theme.onclick = function () { if (typeof toggleDarkMode === 'function') toggleDarkMode(); };
    const outBtn = document.getElementById('ios-more-logout');
    if (outBtn) outBtn.onclick = function () {
      closeMore();
      if (typeof _useSupabase !== 'undefined' && _useSupabase && typeof supabaseSignOut === 'function') supabaseSignOut();
      else if (typeof window.logout === 'function') window.logout();
    };
  }

  function openMore() {
    const el = document.getElementById('ios-more');
    if (!el) return;
    paintMore();
    el.classList.add('open');
    markTab('mehr');
  }
  function closeMore() {
    const el = document.getElementById('ios-more');
    if (el) el.classList.remove('open');
    syncTabs();
  }
  window.iosOpenMore = openMore;
  window.iosCloseMore = closeMore;

  function markTab(id) {
    document.querySelectorAll('#bottom-nav .bottom-nav-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.tab === id);
    });
  }
  function syncTabs() {
    const page = document.querySelector('.page.active')?.id?.replace('page-', '') || '';
    const tab = TABS[page] || 'mehr';
    markTab(tab);
  }

  function retargetNav() {
    const nav = document.getElementById('bottom-nav');
    if (!nav) return;
    nav.innerHTML = [
      tabBtn('start', 'dashboard', 'layout', 'Start'),
      tabBtn('leads', 'contacts', 'users', 'Leads'),
      tabBtn('postfach', 'outreach', 'mail', 'Postfach'),
      tabBtn('aufgaben', 'kanban', 'kanban', 'Aufgaben'),
      tabBtn('mehr', '', 'menu', 'Mehr'),
    ].join('');
    nav.querySelectorAll('.bottom-nav-item').forEach((btn) => {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        const tab = btn.dataset.tab;
        if (tab === 'mehr') { openMore(); return; }
        closeMore();
        if (tab === 'start') showPage('dashboard');
        else if (tab === 'leads') {
          if (typeof dashGo === 'function') dashGo('contacts', { contactFilter: 'lead' });
          else showPage('contacts');
          const title = document.getElementById('page-title');
          if (title && isPhone()) title.textContent = 'Leads';
        } else if (tab === 'postfach') {
          if (typeof window.outreachOpen === 'function') window.outreachOpen('postfach');
          else showPage('outreach');
        } else if (tab === 'aufgaben') showPage('kanban');
      });
    });
    syncTabs();
  }

  function tabBtn(tab, page, icon, label) {
    const ico = svg(icon);
    const inner = ico ? '<span class="tab-ico">' + ico + '</span>' : '<span class="bni">•</span>';
    return '<button type="button" class="bottom-nav-item" data-tab="' + tab + '"'
      + (page ? ' data-page="' + page + '"' : '') + '>' + inner + label + '</button>';
  }

  function wrapShowPage() {
    if (typeof window.showPage !== 'function' || window.showPage.__iosWrapped) return;
    const prev = window.showPage;
    window.showPage = function (id) {
      closeMore();
      const out = prev.apply(this, arguments);
      if (id === 'contacts' && isPhone()) {
        const title = document.getElementById('page-title');
        if (title) title.textContent = 'Leads';
      }
      syncTabs();
      return out;
    };
    window.showPage.__iosWrapped = true;
  }

  
  function watchThread() {
    const mark = function () {
      const page = document.getElementById('page-outreach');
      const thread = document.getElementById('outreach-thread');
      const open = !!(thread && thread.querySelector('.bubble'));
      if (page) page.classList.toggle('thread-open', open);
    };
    mark();
    const obs = new MutationObserver(mark);
    const root = document.getElementById('page-outreach') || document.body;
    obs.observe(root, { childList: true, subtree: true });
  }

  function pullToRefresh() {
    const main = document.getElementById('main-content');
    const ptr = document.getElementById('ios-ptr');
    if (!main || !ptr) return;
    let startY = 0, pulling = false, ready = false;
    function atTop() {
      return (window.scrollY || document.documentElement.scrollTop || main.scrollTop || 0) <= 0;
    }
    document.addEventListener('touchstart', function (e) {
      if (!isPhone() || !atTop()) { pulling = false; return; }
      startY = e.touches[0].clientY;
      pulling = true;
      ready = false;
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      if (!pulling) return;
      const dy = e.touches[0].clientY - startY;
      if (dy > 64) { ready = true; ptr.classList.add('on'); }
    }, { passive: true });
    document.addEventListener('touchend', function () {
      if (!pulling) return;
      pulling = false;
      if (ready) {
        refreshCurrent();
        setTimeout(function () { ptr.classList.remove('on'); }, 700);
      } else ptr.classList.remove('on');
    });
  }

  function refreshCurrent() {
    const id = document.querySelector('.page.active')?.id?.replace('page-', '');
    if (typeof showPage === 'function' && id) showPage(id);
    if (typeof haptikToast === 'function') haptikToast('Aktualisiert');
  }

  function seedDemo() {
    if (!demo || typeof DB === 'undefined') return;
    const today = new Date();
    const iso = (d) => d.toISOString().slice(0, 10);
    const plus = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return iso(d); };
    const contacts = [
      { id: 'demo-c1', firma: 'Schreinerei Seenblick', person: 'Anna Seenblick', email: 'anna@seenblick.example.test', tel: '0731 000001', str: 'Musterweg 12', plz: '89073', ort: 'Ulm', web: 'seenblick.example.test', branche: 'Handwerk', status: 'lead', dealWert: 4800, kundennummer: 'KD-DEMO-1', naechsterSchritt: plus(2), naechsterSchrittText: 'Anrufen und Website-Fragen klären', quelle: '', archiviert: false, createdAt: today.toISOString() },
      { id: 'demo-c2', firma: 'Atelier Lichtfeld', person: 'Jonas Lichtfeld', email: 'jonas@lichtfeld.example.test', tel: '0731 000002', str: 'Lichtgasse 4', plz: '89077', ort: 'Ulm', web: 'lichtfeld.example.test', branche: 'Gestaltung', status: 'lead', dealWert: 3600, kundennummer: 'KD-DEMO-2', naechsterSchritt: plus(1), naechsterSchrittText: 'Kurz vorstellen', quelle: '', archiviert: false, createdAt: today.toISOString() },
      { id: 'demo-c3', firma: 'Café Alpenblick', person: 'Mira Alpenblick', email: 'mira@alpenblick.example.test', tel: '0731 000003', str: 'Bergstraße 8', plz: '89073', ort: 'Ulm', web: 'alpenblick.example.test', branche: 'Gastronomie', status: 'erstgespraech', dealWert: 2900, kundennummer: 'KD-DEMO-3', naechsterSchritt: plus(3), naechsterSchrittText: 'Angebot skizzieren', quelle: '', archiviert: false, createdAt: today.toISOString() },
      { id: 'demo-c4', firma: 'Praxis Sonnenfeld', person: 'Dr. Lea Sonnenfeld', email: 'lea@sonnenfeld.example.test', tel: '0731 000004', str: 'Parkweg 1', plz: '89081', ort: 'Ulm', web: 'sonnenfeld.example.test', branche: 'Gesundheit', status: 'angebot', dealWert: 6400, kundennummer: 'KD-DEMO-4', naechsterSchritt: plus(5), naechsterSchrittText: 'Angebot nachfassen', quelle: '', archiviert: false, createdAt: today.toISOString() },
      { id: 'demo-c5', firma: 'Metallbau Nordhang', person: 'Finn Nordhang', email: 'finn@nordhang.example.test', tel: '0731 000005', str: 'Werkstraße 21', plz: '89079', ort: 'Ulm', web: 'nordhang.example.test', branche: 'Handwerk', status: 'gewonnen', dealWert: 8200, kundennummer: 'KD-DEMO-5', quelle: '', archiviert: false, createdAt: today.toISOString() },
    ];
    const pos = (desc, price) => [{ id: 'p1', desc, qty: 1, price, total: price }];
    DB.contacts = contacts;
    DB.kanban = [
      { id: 'demo-t1', text: 'Rückruf Schreinerei Seenblick', col: 'todo', prio: 'hoch', datum: plus(1), kontaktId: 'demo-c1', notiz: 'Website wirkt auf dem Handy unruhig.', createdAt: today.toISOString() },
      { id: 'demo-t2', text: 'Angebot Atelier Lichtfeld vorbereiten', col: 'doing', prio: 'normal', datum: iso(today), kontaktId: 'demo-c2', notiz: '', createdAt: today.toISOString() },
      { id: 'demo-t3', text: 'Website-Skizze für Café Alpenblick', col: 'todo', prio: 'normal', datum: plus(4), kontaktId: 'demo-c3', notiz: '', createdAt: today.toISOString() },
      { id: 'demo-t4', text: 'Kick-off Metallbau Nordhang vorbereiten', col: 'done', prio: 'normal', datum: plus(-2), kontaktId: 'demo-c5', notiz: '', createdAt: today.toISOString() },
    ];
    DB.angebote = [
      { id: 'demo-a1', nr: 'A-1001', kundeId: 'demo-c4', betreff: 'Neue Praxis-Website', datum: plus(-6), status: 'gesendet', positions: pos('Website und Anfrageformular', 6400), createdAt: today.toISOString() },
    ];
    DB.rechnungen = [
      { id: 'demo-r1', nr: 'R-2044', kundeId: 'demo-c5', betreff: 'Retainer November', datum: plus(-20), faellig: plus(-6), status: 'bezahlt', positions: pos('Marketing-Retainer', 1900), createdAt: plus(-20), archiviert: false },
      { id: 'demo-r2', nr: 'R-2048', kundeId: 'demo-c5', betreff: 'Retainer Dezember', datum: plus(-2), faellig: plus(12), status: 'offen-rg', positions: pos('Marketing-Retainer', 1900), createdAt: plus(-2), archiviert: false },
    ];
    DB.wiedervorlagen = [
      { id: 'demo-w1', titel: 'Anna Seenblick anrufen', datum: plus(1), erledigt: false, kontaktId: 'demo-c1' },
    ];
    if (typeof window.save === 'function' && !window.save.__iosDemo) {
      const prev = window.save;
      window.save = function () { return; };
      window.save.__iosDemo = true;
      window.__voSaveOriginal = prev;
    }
    document.body.classList.add('dark-mode');
    try { /* nur in der Demo-Ansicht, nicht in den gespeicherten Einstellungen */ } catch (e) {}
    const ls = document.getElementById('login-screen');
    if (ls) { ls.style.display = 'none'; ls.classList.add('hidden'); }
    document.querySelectorAll('.page').forEach((p) => {
      if (p.querySelector('.ios-demo-banner')) return;
      const b = document.createElement('div');
      b.className = 'ios-demo-banner';
      b.textContent = 'Demo – keine echten Daten';
      p.prepend(b);
    });
  }

  function startDemoPage() {
    if (!demo) return;
    const page = params.get('page') || 'dashboard';
    const ok = ['dashboard', 'contacts', 'kanban', 'outreach', 'kalender', 'pipeline', 'angebote', 'rechnungen'];
    const id = ok.indexOf(page) >= 0 ? page : 'dashboard';
    if (id === 'outreach' && typeof window.outreachOpen === 'function') {
      window.outreachOpen(params.get('tab') || 'postfach');
    } else if (id === 'contacts' && typeof dashGo === 'function') {
      dashGo('contacts', { contactFilter: params.get('filter') || 'lead' });
      const title = document.getElementById('page-title');
      if (title) title.textContent = 'Leads';
    } else if (typeof showPage === 'function') {
      showPage(id);
    }
    if (params.get('sheet') === 'aufgabe' && typeof openKanbanTaskModal === 'function') {
      setTimeout(function () { openKanbanTaskModal(); }, 300);
    }
    if (params.get('sheet') === 'mehr') setTimeout(openMore, 300);
  }

  window.voStartIosDemo = function () {
    seedDemo();
    startDemoPage();
    return true;
  };

  function boot() {
    injectChrome();
    retargetNav();
    wrapShowPage();
    pullToRefresh();
    watchThread();
    if (demo) {
      seedDemo();
      startDemoPage();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  // Outreach und andere Skripte kommen danach: Tabs nochmal anbinden.
  window.addEventListener('load', function () {
    wrapShowPage();
    if (demo) startDemoPage();
    syncTabs();
  });
})();
