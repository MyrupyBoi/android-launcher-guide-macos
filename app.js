(() => {
  'use strict';

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const STORAGE_KEY = 'android-launcher-guide-macos-v1';
  const THEMES = ['auto', 'light', 'dark'];
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  /* ---------- state ---------- */
  let S = {
    done: [],
    lines: false,
    theme: 'auto',
    known: [],
    ford: [],
    fpos: 0,
    funk: false,
    ftopic: 'all',
    frev: false,
    notes: {},
  };

  /* ---------- responsive table labels ---------- */
  $$('.stack').forEach((table) => {
    const headers = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    table.querySelectorAll('tbody tr').forEach((tr) => {
      let col = 0;
      [...tr.cells].forEach((td) => {
        td.dataset.l = headers[col] || '';
        col += td.colSpan || 1;
      });
    });
  });

  /* ---------- code blocks: header + copy + highlight ---------- */
  const hl = (el) => {
    if (!el || !window.hljs) return;
    delete el.dataset.highlighted;
    try {
      window.hljs.highlightElement(el);
    } catch {
      // Leave unhighlighted if language grammar unavailable
    }
  };

  const copyText = async (text, btn) => {
    const orig = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
    } catch {
      // Fallback for non-secure contexts
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        btn.textContent = 'Copied';
      } catch {
        btn.textContent = 'Copy failed';
      }
    }
    setTimeout(() => { btn.textContent = orig; }, 1600);
  };

  $$('.code').forEach((wrap) => {
    const code = wrap.querySelector('code');
    if (!code) return;
    const head = document.createElement('div');
    head.className = 'ch';
    const lab = document.createElement('span');
    lab.textContent = wrap.dataset.f || 'code';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy';
    btn.textContent = 'Copy';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      copyText(code.innerText, btn);
    });
    head.append(lab, btn);
    wrap.prepend(head);
    if (!code.classList.contains('language-plaintext')) hl(code);
  });

  /* ---------- persistence (serialized queue -> server.py / localStorage) ---------- */
  const savePill = $('#save-status');
  const saveDot = savePill?.querySelector('.dot');
  const saveText = $('#save-text');

  const setSaveStatus = (kind, msg) => {
    if (saveText) saveText.textContent = msg;
    if (saveDot) {
      saveDot.classList.remove('ok', 'warn');
      if (kind === 'ok') saveDot.classList.add('ok');
      if (kind === 'warn') saveDot.classList.add('warn');
    }
  };

  const formatTime = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  const readLocal = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch {
      return {};
    }
  };

  const writeLocal = (data) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Ignore quota errors
    }
  };

  const hasMeaningfulState = (d) =>
    d && (
      (Array.isArray(d.done) && d.done.length > 0) ||
      (Array.isArray(d.known) && d.known.length > 0) ||
      (d.notes && Object.values(d.notes).some((v) => String(v || '').trim().length > 0)) ||
      d.lines === true ||
      (d.theme && d.theme !== 'auto')
    );

  let serverActive = false;
  let saveInFlight = false;
  let saveQueued = false;
  let noteTimer = null;

  const persistableState = () => ({
    done: [...new Set(S.done)],
    lines: !!S.lines,
    theme: THEMES.includes(S.theme) ? S.theme : 'auto',
    known: [...new Set(S.known)],
    ford: S.ford,
    fpos: S.fpos | 0,
    funk: !!S.funk,
    ftopic: S.ftopic || 'all',
    notes: S.notes || {},
  });

  const flushServer = async () => {
    if (!location.protocol.startsWith('http')) {
      setSaveStatus('warn', 'Browser storage only (run start_guide.command or ./start_guide.sh)');
      return;
    }
    if (saveInFlight) {
      saveQueued = true;
      return;
    }
    saveInFlight = true;
    const payload = persistableState();
    try {
      const res = await fetch('/api/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      serverActive = true;
      setSaveStatus('ok', `Saved to progress.json · ${formatTime()}`);
    } catch {
      serverActive = false;
      setSaveStatus('warn', 'Browser storage only (server unreachable)');
    } finally {
      saveInFlight = false;
      if (saveQueued) {
        saveQueued = false;
        flushServer();
      }
    }
  };

  const save = () => {
    writeLocal(persistableState());
    flushServer();
  };

  const loadFromServer = async () => {
    if (!location.protocol.startsWith('http')) {
      setSaveStatus('warn', 'Browser storage only (run start_guide.command or ./start_guide.sh)');
      return null;
    }
    try {
      const res = await fetch('/api/progress', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const remote = await res.json();
      serverActive = true;
      if (hasMeaningfulState(remote)) {
        setSaveStatus('ok', 'Saved to progress.json');
        return remote;
      }
      const local = readLocal();
      if (hasMeaningfulState(local)) {
        await fetch('/api/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(local),
        });
        setSaveStatus('ok', 'Synced browser progress to progress.json');
        return local;
      }
      setSaveStatus('ok', 'Saved to progress.json');
      return {};
    } catch {
      serverActive = false;
      setSaveStatus('warn', 'Browser storage only (run start_guide.command or ./start_guide.sh)');
      return null;
    }
  };

  const flushNotesOnExit = () => {
    if (noteTimer) {
      clearTimeout(noteTimer);
      noteTimer = null;
      writeLocal(persistableState());
      if (serverActive && navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify(persistableState())], { type: 'application/json' });
        navigator.sendBeacon('/api/progress', blob);
      }
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushNotesOnExit();
  });
  window.addEventListener('pagehide', flushNotesOnExit);

  /* ---------- progress UI, theme, takeaway toggle & notes ---------- */
  const boxes = $$('section.sec input[type="checkbox"][id]').filter((b) => !b.closest('.sim') && !b.closest('.design-lab'));
  const noteInputs = $$('textarea[data-note]');

  const applyTheme = () => {
    const theme = THEMES.includes(S.theme) ? S.theme : 'auto';
    if (theme === 'auto') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.dataset.theme = theme;
    }
    const label = theme === 'auto' ? 'Auto' : theme[0].toUpperCase() + theme.slice(1);
    const btn = $('#theme-btn');
    if (btn) btn.textContent = `Theme: ${label}`;
  };

  const drawProgress = () => {
    let total = 0;
    let ticked = 0;
    let nextAssigned = false;

    $$('section.sec').forEach((sec) => {
      const secBoxes = boxes.filter((b) => sec.contains(b));
      const n = secBoxes.filter((b) => b.checked).length;
      const len = secBoxes.length;
      total += len;
      ticked += n;

      const card = $(`.roadmap [data-sec="${sec.id}"]`);
      if (card) {
        const pct = len ? (n / len) * 100 : 0;
        const bar = card.querySelector('.pg i');
        const label = card.querySelector('.pn');
        if (bar) bar.style.width = `${pct}%`;
        if (label) label.textContent = n === len && len > 0 ? 'All done' : `${n} of ${len} done`;
        const isDone = len > 0 && n === len;
        card.classList.toggle('done', isDone);
        if (!isDone && !nextAssigned) {
          card.classList.add('next');
          nextAssigned = true;
        } else {
          card.classList.remove('next');
        }
      }

      const sp = sec.querySelector('.secprog');
      if (sp) sp.textContent = `${n} of ${len} ticked`;
    });

    const overall = $('#overall');
    if (overall) overall.textContent = `${ticked} of ${total} ticked overall`;
    const obar = $('#obar');
    if (obar) obar.style.width = `${total ? (ticked / total) * 100 : 0}%`;

    document.body.classList.toggle('lines', !!S.lines);
    const linesBtn = $('#lines');
    if (linesBtn) {
      linesBtn.setAttribute('aria-pressed', String(!!S.lines));
      linesBtn.textContent = S.lines ? 'Show full guide' : 'Key takeaways only';
    }
    applyTheme();
  };

  boxes.forEach((b) => {
    b.addEventListener('change', () => {
      S.done = boxes.filter((x) => x.checked).map((x) => x.id);
      save();
      drawProgress();
    });
  });

  noteInputs.forEach((ta) => {
    const key = ta.dataset.note;
    ta.addEventListener('input', () => {
      S.notes = S.notes || {};
      S.notes[key] = ta.value;
      writeLocal(persistableState());
      if (noteTimer) clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        noteTimer = null;
        flushServer();
      }, 450);
    });
  });

  $('#lines')?.addEventListener('click', () => {
    S.lines = !S.lines;
    save();
    drawProgress();
  });

  $('#theme-btn')?.addEventListener('click', () => {
    const idx = THEMES.indexOf(S.theme);
    S.theme = THEMES[(idx + 1) % THEMES.length];
    save();
    applyTheme();
  });

  let clearArmed = 0;
  const resetBtn = $('#reset');
  resetBtn?.addEventListener('click', () => {
    if (Date.now() - clearArmed < 4000) {
      S.done = [];
      boxes.forEach((b) => { b.checked = false; });
      clearArmed = 0;
      resetBtn.textContent = 'Clear ticks';
      save();
      drawProgress();
    } else {
      clearArmed = Date.now();
      resetBtn.textContent = 'Press again to clear';
      setTimeout(() => {
        if (clearArmed && Date.now() - clearArmed >= 4000) {
          clearArmed = 0;
          resetBtn.textContent = 'Clear ticks';
        }
      }, 4100);
    }
  });

  /* ---------- export / import JSON ---------- */
  $('#export-btn')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(persistableState(), null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'android-launcher-macos-progress.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $('#import-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Root must be a JSON object');
      }
      hydrate(parsed);
      save();
      setSaveStatus(serverActive ? 'ok' : 'warn', serverActive ? 'Imported & saved to progress.json' : 'Imported to browser storage');
    } catch {
      setSaveStatus('warn', 'Import failed — invalid JSON file');
    } finally {
      e.target.value = '';
    }
  });

  /* ---------- sticky TOC active highlight ---------- */
  const navLinks = new Map($$('nav.toc a[data-nav]').map((a) => [a.dataset.nav, a]));
  if ('IntersectionObserver' in window && navLinks.size) {
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          navLinks.forEach((a) => a.classList.remove('active'));
          const active = navLinks.get(entry.target.id);
          if (active) active.classList.add('active');
        }
      });
    }, { rootMargin: '-25% 0px -65% 0px' });
    $$('section[id]').forEach((sec) => {
      if (navLinks.has(sec.id)) obs.observe(sec);
    });
  }

  /* ---------- SANDBOX 1: Home Intent & Lifecycle Simulator ---------- */
  const simEl = $('#intent-sim');
  if (simEl) {
    const baseApps = [
      { name: 'Settings', sys: true },
      { name: 'Phone', sys: true },
      { name: 'Clock', sys: true },
      { name: 'Camera', sys: false },
      { name: 'Maps', sys: false },
      { name: 'Notes', sys: false },
      { name: 'Music', sys: false },
      { name: 'Photos', sys: false },
    ];
    let installedCount = 0;
    let stack = ['PulseLauncher (Home)'];
    let logLines = [{ cls: 'p', text: 'Ready. Toggle manifest flags above, then trigger phone actions.' }];

    const getFlags = () => ({
      home: $('#sim-home').checked,
      def: $('#sim-def').checked,
      single: $('#sim-single').checked,
      wp: $('#sim-wp').checked,
      query: $('#sim-query').checked,
    });

    const addLog = (cls, text) => {
      logLines.push({ cls, text });
      if (logLines.length > 26) logLines = logLines.slice(-26);
    };

    const renderSim = () => {
      const f = getFlags();
      const xml = [
        f.query
          ? '<uses-permission android:name="android.permission.QUERY_ALL_PACKAGES" />'
          : '<!-- QUERY_ALL_PACKAGES omitted (API 30+ hides apps!) -->',
        '',
        '<activity',
        '    android:name=".MainActivity"',
        '    android:exported="true"',
        `    android:launchMode="${f.single ? 'singleTask' : 'standard'}"`,
        f.wp ? '    android:theme="@style/Theme.WallpaperTransparent">' : '    android:theme="@style/Theme.OpaqueSolid">',
        '    <intent-filter>',
        '        <action android:name="android.intent.action.MAIN" />',
        f.home ? '        <category android:name="android.intent.category.HOME" />' : '        <!-- Missing CATEGORY_HOME -->',
        f.def ? '        <category android:name="android.intent.category.DEFAULT" />' : '        <!-- Missing CATEGORY_DEFAULT -->',
        '    </intent-filter>',
        '</activity>',
      ].join('\n');

      const mc = $('#sim-manifest');
      if (mc) {
        mc.textContent = xml;
        hl(mc);
      }

      const wpBadge = $('#sim-wp-badge');
      if (wpBadge) {
        wpBadge.textContent = f.wp ? 'Wallpaper visible' : 'Opaque background';
        wpBadge.className = `sim-badge ${f.wp ? 'ok' : 'warn'}`;
      }

      const eligible = f.home && f.def;
      const resBadge = $('#sim-res-badge');
      const resMsg = $('#sim-res-msg');
      if (eligible) {
        resBadge.textContent = 'Eligible Home';
        resBadge.className = 'sim-badge ok';
        resMsg.textContent = 'Android resolves ACTION_MAIN + CATEGORY_HOME + CATEGORY_DEFAULT to PulseLauncher.';
      } else {
        resBadge.textContent = 'Ignored by Home';
        resBadge.className = 'sim-badge err';
        resMsg.textContent = !f.home
          ? 'Missing CATEGORY_HOME — falls back to stock Pixel Launcher.'
          : 'Missing CATEGORY_DEFAULT — Android silently omits PulseLauncher from the Home chooser!';
      }

      const st = $('#sim-stack');
      st.innerHTML = stack.map((item, i) =>
        `<li class="${i === stack.length - 1 ? 'top' : ''}">${esc(item)}</li>`
      ).join('');

      const visBadge = $('#sim-vis-badge');
      const visMsg = $('#sim-vis-msg');
      const allApps = [...baseApps];
      for (let i = 1; i <= installedCount; i += 1) {
        allApps.push({ name: `SampleApp ${i}`, sys: false });
      }
      if (f.query) {
        visBadge.textContent = `${allApps.length} / ${allApps.length} visible`;
        visBadge.className = 'sim-badge ok';
        visMsg.textContent = 'LauncherApps returns all installed launchable activities.';
      } else {
        const visibleCount = allApps.filter((a) => a.sys).length;
        visBadge.textContent = `${visibleCount} / ${allApps.length} visible`;
        visBadge.className = 'sim-badge warn';
        visMsg.textContent = 'Android 11+ filtering hides third-party apps without QUERY_ALL_PACKAGES.';
      }
      $('#sim-apps').innerHTML = allApps.map((a) => {
        const hidden = !f.query && !a.sys;
        return `<span class="${hidden ? 'hidden-app' : ''}">${esc(a.name)}</span>`;
      }).join('');

      const logEl = $('#sim-log');
      logEl.innerHTML = logLines.map((l) => {
        if (l.cls) return `<span class="${l.cls}">${esc(l.text)}</span>`;
        return esc(l.text);
      }).join('\n');
      logEl.scrollTop = logEl.scrollHeight;
    };

    ['sim-home', 'sim-def', 'sim-single', 'sim-wp', 'sim-query'].forEach((id) => {
      $(`#${id}`)?.addEventListener('change', () => {
        addLog('w', `Manifest updated: ${id.replace('sim-', '')} = ${$(`#${id}`).checked}`);
        renderSim();
      });
    });

    $('#sim-btn-home')?.addEventListener('click', () => {
      const f = getFlags();
      if (!f.home || !f.def) {
        stack = ['Pixel Launcher (Stock Home)'];
        addLog('e', 'I/ActivityTaskManager: Home intent did NOT match PulseLauncher -> launching stock Home');
      } else if (f.single) {
        const alreadyTop = stack.length === 1 && stack[0].startsWith('PulseLauncher');
        stack = ['PulseLauncher (Home)'];
        if (alreadyTop) {
          addLog('p', 'D/PulseLauncher: onNewIntent(CATEGORY_HOME) -> reused singleTask, drawer reset');
        } else {
          addLog('p', 'I/ActivityTaskManager: Resumed existing singleTask PulseLauncher');
        }
      } else {
        stack.push('PulseLauncher (dup)');
        if (stack.length > 6) stack = stack.slice(-6);
        addLog('w', 'W/PulseLauncher: launchMode="standard" pushed a DUPLICATE Home Activity onto the stack!');
      }
      renderSim();
    });

    $('#sim-btn-back')?.addEventListener('click', () => {
      if (stack.length > 1) {
        const popped = stack.pop();
        addLog('', `I/ActivityTaskManager: Back popped ${popped}`);
      } else {
        addLog('p', 'D/PulseLauncher: BackHandler consumed Back at root Home screen (stays open)');
      }
      renderSim();
    });

    $('#sim-btn-clock')?.addEventListener('click', () => {
      stack.push('Clock App');
      if (stack.length > 6) stack = stack.slice(-6);
      addLog('', 'I/LauncherApps: startMainActivity(com.google.android.deskclock) with clip reveal');
      renderSim();
    });

    $('#sim-btn-install')?.addEventListener('click', () => {
      installedCount += 1;
      const f = getFlags();
      if (f.query) {
        addLog('p', `D/LauncherApps.Callback: onPackageAdded(SampleApp ${installedCount}) -> drawer updated`);
      } else {
        addLog('w', `W/LauncherApps: SampleApp ${installedCount} installed, but hidden (missing QUERY_ALL_PACKAGES)`);
      }
      renderSim();
    });

    $('#sim-btn-reset')?.addEventListener('click', () => {
      $('#sim-home').checked = true;
      $('#sim-def').checked = true;
      $('#sim-single').checked = true;
      $('#sim-wp').checked = true;
      $('#sim-query').checked = true;
      installedCount = 0;
      stack = ['PulseLauncher (Home)'];
      logLines = [{ cls: 'p', text: 'Simulator reset to recommended launcher manifest.' }];
      renderSim();
    });

    renderSim();
  }

  /* ---------- SANDBOX 2: Live Launcher Design & Grid Playground ---------- */
  const labEl = $('#design-lab');
  if (labEl) {
    const sampleIcons = [
      ['Ca', '#2b7a5b', 'Camera'], ['Ma', '#3276a8', 'Maps'], ['No', '#b87a24', 'Notes'],
      ['Mu', '#b3465a', 'Music'], ['Ph', '#4a69bd', 'Photos'], ['Cl', '#4f5d75', 'Clock'],
      ['Fi', '#2f855a', 'Files'], ['We', '#2c7a7b', 'Weather'], ['Bo', '#8c5a3c', 'Books'],
      ['Po', '#a64d3b', 'Podcast'], ['Dr', '#2b6cb0', 'Drive'], ['Tr', '#3c7a67', 'Transit'],
      ['Ne', '#5c5470', 'News'], ['Ca', '#6d8a3c', 'Calc'], ['Se', '#495057', 'Settings'],
      ['He', '#b84a4a', 'Health'], ['Co', '#396e6e', 'Code'], ['Ma', '#7e5a3b', 'Mail'],
      ['St', '#2e7d5a', 'Store'], ['Wa', '#3f6a8a', 'Wallet'], ['Re', '#8a6b2d', 'Reader'],
      ['Ti', '#526570', 'Timer'], ['Ga', '#7d4d63', 'Games'], ['Me', '#2f6f4e', 'Meet'],
    ];
    const dockIcons = [
      ['Ph', '#1b8a5a', 'Phone'], ['Ms', '#2575b8', 'Messages'],
      ['Br', '#d97706', 'Browser'], ['Cm', '#374151', 'Camera'], ['Mu', '#be3f58', 'Music'],
    ];

    const maskRadius = {
      squircle: '28%',
      circle: '50%',
      rounded: '18%',
      teardrop: '50% 50% 8% 50%',
    };

    const renderLab = () => {
      const cols = Number($('#lab-cols').value);
      const rows = Number($('#lab-rows').value);
      const iconDp = Number($('#lab-size').value);
      const dockCount = Number($('#lab-dock-count').value);
      const shape = $('#lab-shape').value;
      const searchPos = $('#lab-search').value;
      const wp = $('#lab-wp').value;
      const scrimPct = Number($('#lab-scrim-range').value);
      const showLabels = $('#lab-labels').checked;
      const showThumb = $('#lab-thumb-toggle').checked;

      $('#lab-cols-val').textContent = String(cols);
      $('#lab-rows-val').textContent = String(rows);
      $('#lab-size-val').textContent = `${iconDp}dp`;
      $('#lab-dock-val').textContent = String(dockCount);
      $('#lab-scrim-val').textContent = `${scrimPct}%`;

      const phone = $('#lab-phone');
      phone.className = `phone-frame wp-${wp}`;
      $('#lab-scrim').style.opacity = String(scrimPct / 100);
      $('#lab-thumb').classList.toggle('show', showThumb);

      const useLightText = wp !== 'bright' || scrimPct >= 30;
      phone.style.color = useLightText ? '#ffffff' : '#16221c';

      $('#lab-search-top').style.display = searchPos === 'top' ? 'flex' : 'none';
      $('#lab-search-bottom').style.display = searchPos === 'bottom' ? 'flex' : 'none';

      // Scale preview icon size visually to fit 286px frame representing ~390dp
      const pxScale = 0.62;
      const icoPx = Math.round(iconDp * pxScale);
      const radius = maskRadius[shape] || '28%';

      const grid = $('#lab-grid');
      grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
      const shownCount = Math.min(cols * Math.min(rows - 1, 3), sampleIcons.length);
      grid.innerHTML = sampleIcons.slice(0, shownCount).map(([abbr, bg, name]) => `
        <div class="p-app">
          <div class="p-ico" style="width:${icoPx}px;height:${icoPx}px;border-radius:${radius};background:${bg}">${esc(abbr)}</div>
          ${showLabels ? `<span class="p-lbl" style="text-shadow:${useLightText ? '0 1px 3px rgba(0,0,0,.7)' : 'none'}">${esc(name)}</span>` : ''}
        </div>
      `).join('');

      const dock = $('#lab-dock');
      dock.style.gridTemplateColumns = `repeat(${dockCount}, minmax(0, 1fr))`;
      dock.innerHTML = dockIcons.slice(0, dockCount).map(([abbr, bg]) => `
        <div class="p-app">
          <div class="p-ico" style="width:${Math.min(icoPx, 36)}px;height:${Math.min(icoPx, 36)}px;border-radius:${radius};background:${bg}">${esc(abbr)}</div>
        </div>
      `).join('');

      // Live ergonomics & contrast audit (simulating 390dp wide screen with 16dp side padding)
      const usableW = 390 - 32;
      const cellW = Math.floor(usableW / cols);
      const targetOk = cellW >= 48 && cellW - iconDp >= 6;
      const thumbStatus = searchPos === 'bottom' ? ['ok', 'Thumb zone: Excellent (bottom search)']
        : searchPos === 'hidden' ? ['ok', 'Thumb zone: Good (gesture search)']
        : ['warn', 'Thumb zone: Stretch (top search)'];
      const contrastOk = !(wp === 'sunset' && scrimPct < 15) && !(wp === 'bright' && scrimPct >= 15 && scrimPct < 30);

      const audit = [
        [targetOk ? '' : 'warn', `Cell width: ${cellW}dp (${cellW >= 48 ? '≥48dp target OK' : 'tight'})`],
        [cellW - iconDp >= 6 ? '' : 'err', `Icon gutter: ${cellW - iconDp}dp`],
        [thumbStatus[0] === 'ok' ? '' : 'warn', thumbStatus[1]],
        [contrastOk ? '' : 'warn', contrastOk ? 'Label contrast: Readable' : 'Label contrast: Increase scrim'],
      ];
      $('#lab-audit').innerHTML = audit.map(([cls, txt]) =>
        `<span class="audit-chip ${cls}">${esc(txt)}</span>`
      ).join('');

      const shapeEnum = shape.toUpperCase();
      const searchEnum = searchPos.toUpperCase();
      const kt = [
        'package com.example.pulselauncher.design',
        '',
        'import androidx.compose.runtime.Immutable',
        '',
        `enum class IconShapeMask { SQUIRCLE, CIRCLE, ROUNDED, TEARDROP }`,
        `enum class SearchPlacement { BOTTOM, TOP, HIDDEN }`,
        '',
        '@Immutable',
        'data class LauncherDesignSpec(',
        `    val columns: Int = ${cols},`,
        `    val rows: Int = ${rows},`,
        `    val iconSizeDp: Int = ${iconDp},`,
        `    val dockSlots: Int = ${dockCount},`,
        `    val iconShape: IconShapeMask = IconShapeMask.${shapeEnum},`,
        `    val searchPlacement: SearchPlacement = SearchPlacement.${searchEnum},`,
        `    val showLabels: Boolean = ${showLabels},`,
        `    val scrimAlpha: Float = ${(scrimPct / 100).toFixed(2)}f`,
        ')',
      ].join('\n');

      const ktEl = $('#lab-kotlin');
      ktEl.textContent = kt;
      hl(ktEl);
    };

    [
      'lab-cols', 'lab-rows', 'lab-size', 'lab-dock-count',
      'lab-shape', 'lab-search', 'lab-wp', 'lab-scrim-range',
      'lab-labels', 'lab-thumb-toggle',
    ].forEach((id) => {
      const el = $(`#${id}`);
      el?.addEventListener('input', renderLab);
      el?.addEventListener('change', renderLab);
    });

    renderLab();
  }

  /* ---------- FLASHCARDS ---------- */
  const cardList = $('#cards');
  const cardItems = cardList ? [...cardList.children] : [];
  const cardById = Object.fromEntries(cardItems.map((li) => [li.dataset.id, li]));
  const topicSelect = $('#f-topic');

  if (topicSelect && cardItems.length) {
    const counts = new Map();
    cardItems.forEach((li) => {
      const t = li.dataset.t || 'General';
      counts.set(t, (counts.get(t) || 0) + 1);
    });
    topicSelect.innerHTML = `<option value="all">All topics (${cardItems.length})</option>` +
      [...counts.entries()].map(([t, c]) => `<option value="${esc(t)}">${esc(t)} (${c})</option>`).join('');
  }

  const activePool = () => S.ford.filter((id) => {
    const li = cardById[id];
    if (!li) return false;
    if (S.ftopic && S.ftopic !== 'all' && li.dataset.t !== S.ftopic) return false;
    if (S.funk && S.known.includes(id)) return false;
    return true;
  });

  const drawQuiz = () => {
    if (!cardList) return;
    cardList.classList.add('live');
    const L = activePool();
    if (S.fpos >= L.length || S.fpos < 0) S.fpos = 0;
    cardItems.forEach((li) => li.classList.remove('on', 'show'));
    const curId = L[S.fpos];
    const cur = cardById[curId];
    if (cur) {
      cur.classList.add('on');
      if (S.frev) cur.classList.add('show');
    }
    $('#f-show').textContent = S.frev ? 'Hide answer' : 'Show answer';
    const isKnown = !!cur && S.known.includes(curId);
    $('#f-known').setAttribute('aria-pressed', String(isKnown));
    $('#f-known').textContent = isKnown ? 'Marked as known' : 'I knew this';
    $('#f-unk').setAttribute('aria-pressed', String(!!S.funk));
    if (topicSelect) topicSelect.value = S.ftopic || 'all';
    $('#f-meta').textContent = (
      cur ? `Card ${S.fpos + 1} of ${L.length}` : 'Nothing left in this filter — every card is marked known'
    ) + ` · ${S.known.length} of ${cardItems.length} known overall`;
    $('#f-bar').style.width = `${cardItems.length ? (S.known.length / cardItems.length) * 100 : 0}%`;
  };

  const moveCard = (delta) => {
    const L = activePool();
    if (!L.length) return;
    S.fpos = (S.fpos + delta + L.length) % L.length;
    S.frev = false;
    save();
    drawQuiz();
  };

  $('#f-prev')?.addEventListener('click', () => moveCard(-1));
  $('#f-next')?.addEventListener('click', () => moveCard(1));
  $('#f-show')?.addEventListener('click', () => { S.frev = !S.frev; drawQuiz(); });
  $('#f-known')?.addEventListener('click', () => {
    const id = activePool()[S.fpos];
    if (!id) return;
    S.known = S.known.includes(id) ? S.known.filter((x) => x !== id) : [...S.known, id];
    if (S.funk) S.frev = false;
    save();
    drawQuiz();
  });
  $('#f-unk')?.addEventListener('click', () => {
    S.funk = !S.funk;
    S.fpos = 0;
    S.frev = false;
    save();
    drawQuiz();
  });
  $('#f-shuf')?.addEventListener('click', () => {
    const a = [...S.ford];
    for (let i = a.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    S.ford = a;
    S.fpos = 0;
    S.frev = false;
    save();
    drawQuiz();
  });
  topicSelect?.addEventListener('change', (e) => {
    S.ftopic = e.target.value;
    S.fpos = 0;
    S.frev = false;
    save();
    drawQuiz();
  });
  $('#quiz')?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); moveCard(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); moveCard(-1); }
    else if (e.key === 'Enter' && e.target.id === 'quiz') { e.preventDefault(); S.frev = !S.frev; drawQuiz(); }
  });

  /* ---------- hydrate & boot ---------- */
  const hydrate = (src) => {
    const ids = cardItems.map((li) => li.dataset.id);
    const validFord = Array.isArray(src.ford) && src.ford.length === ids.length && src.ford.every((id) => cardById[id]);
    S = {
      done: Array.isArray(src.done) ? src.done : [],
      lines: !!src.lines,
      theme: THEMES.includes(src.theme) ? src.theme : 'auto',
      known: (Array.isArray(src.known) ? src.known : []).filter((id) => cardById[id]),
      ford: validFord ? src.ford : ids,
      fpos: Number.isFinite(src.fpos) ? (src.fpos | 0) : 0,
      funk: !!src.funk,
      ftopic: typeof src.ftopic === 'string' ? src.ftopic : 'all',
      frev: false,
      notes: src.notes && typeof src.notes === 'object' && !Array.isArray(src.notes) ? { ...src.notes } : {},
    };
    boxes.forEach((b) => { b.checked = S.done.includes(b.id); });
    noteInputs.forEach((ta) => { ta.value = S.notes[ta.dataset.note] || ''; });
    drawProgress();
    drawQuiz();
  };

  // Paint immediately from localStorage, then reconcile with disk progress.json
  hydrate(readLocal());
  loadFromServer().then((remote) => {
    if (remote && Object.keys(remote).length > 0) {
      hydrate(remote);
      writeLocal(persistableState());
    }
  });
})();
