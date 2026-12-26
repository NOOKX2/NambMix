import { AudioEngine, EQ_FREQS } from './audio.js';
import { DEFAULTS, PRESETS, SKINS, RGB_MODES, BG_SKINS, BG_RGB_MODES } from './presets.js';

const $ = (sel) => document.querySelector(sel);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const $$ = (sel) => [...document.querySelectorAll(sel)];
const bridge = window.nambmix || { platform: 'web', minimize() {}, close() { window.close(); }, setMode() {}, openExternal(u) { window.open(u); } };
const IS_MAC = bridge.platform === 'darwin';
const IS_WIN = bridge.platform === 'win32';
const VIRTUAL_RE = /blackhole|cable output|cable input|vb-audio|voicemeeter|soundflower|loopback/i;
const STORE_KEY = 'nambmix.settings.v1';

const engine = new AudioEngine();
let s = loadSettings();
let inputs = [];
let outputs = [];
let isMini = false;
const updaters = [];

// ---------------- Settings ----------------

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    const merged = { ...DEFAULTS, ...saved };
    if (!SKINS[merged.skin] && !RGB_MODES[merged.skin]) merged.skin = 'cyber';
    if (!BG_SKINS[merged.bgSkin] && !BG_RGB_MODES[merged.bgSkin]) merged.bgSkin = 'cyber';
    if (!saved.skinV3) {
      merged.skin = 'cyber';
      merged.skinV3 = true;
    }
    if (!saved.systemV1) {
      merged.inputId = '';
      merged.systemV1 = true;
    }
    if (!Array.isArray(merged.eq) || merged.eq.length !== 10) merged.eq = [...DEFAULTS.eq];
    return merged;
  } catch {
    return { ...DEFAULTS, eq: [...DEFAULTS.eq] };
  }
}

let saveTimer = null;
function update(patch) {
  s = { ...s, ...patch };
  engine.apply(s);
  render();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(STORE_KEY, JSON.stringify(s)), 250);
}

function render() {
  updaters.forEach((fn) => fn());
}

// ---------------- Generic widgets ----------------

function makeKnob(el) {
  const key = el.dataset.key;
  const size = 50;
  const r = 20;
  el.innerHTML = `
    <div class="k-title">${el.dataset.title}</div>
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="25" cy="25" r="${r}" fill="none" stroke="rgba(133,151,168,.35)" stroke-width="2"/>
      <path class="arc" fill="none" stroke-width="3" stroke-linecap="round"/>
      <circle class="dot" r="3.6" fill="#fff"/>
    </svg>
    <div class="k-val"></div>`;
  const svg = el.querySelector('svg');
  const arc = el.querySelector('.arc');
  const dot = el.querySelector('.dot');
  const val = el.querySelector('.k-val');
  const min = -12;
  const max = 12;
  const polar = (deg, rad) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [25 + rad * Math.cos(a), 25 + rad * Math.sin(a)];
  };

  updaters.push(() => {
    const v = s[key];
    const frac = (v - min) / (max - min);
    const start = -135;
    const end = start + 270 * frac;
    const [x0, y0] = polar(start, r);
    const [x1, y1] = polar(end, r);
    const large = end - start > 180 ? 1 : 0;
    arc.setAttribute('d', frac > 0.001 ? `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}` : '');
    arc.setAttribute('stroke', v === 0 ? 'rgba(123,150,180,.5)' : '#29c5ff');
    const [dx, dy] = polar(end, r - 7);
    dot.setAttribute('cx', dx);
    dot.setAttribute('cy', dy);
    val.innerHTML = `${v.toFixed(1)}<small>dB</small>`;
    val.classList.toggle('changed', v !== 0);
  });

  let startY = 0;
  let startV = 0;
  svg.addEventListener('pointerdown', (e) => {
    svg.setPointerCapture(e.pointerId);
    startY = e.clientY;
    startV = s[key];
  });
  svg.addEventListener('pointermove', (e) => {
    if (!svg.hasPointerCapture(e.pointerId)) return;
    const v = startV + ((startY - e.clientY) / 150) * (max - min);
    update({ [key]: Math.max(min, Math.min(max, Math.round(v * 2) / 2)) });
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const v = s[key] + (e.deltaY < 0 ? 0.5 : -0.5);
    update({ [key]: Math.max(min, Math.min(max, v)) });
  });
  svg.addEventListener('dblclick', () => update({ [key]: 0 }));
}

function makeFader(el, min = -60, max = 12) {
  const key = el.dataset.key;
  el.innerHTML = '<div class="track"><div class="fill"></div></div><div class="flabel">Fader Gain</div><div class="thumb"></div>';
  const thumb = el.querySelector('.thumb');
  const fill = el.querySelector('.fill');
  const pad = 19;

  updaters.push(() => {
    const h = el.clientHeight || 300;
    const frac = (s[key] - min) / (max - min);
    thumb.style.top = `${pad + (h - pad * 2) * (1 - frac)}px`;
    fill.style.height = `${Math.max(0, Math.min(100, frac * 100))}%`;
  });

  const setFromY = (clientY) => {
    const rect = el.getBoundingClientRect();
    const frac = 1 - (clientY - rect.top - pad) / (rect.height - pad * 2);
    const v = min + Math.max(0, Math.min(1, frac)) * (max - min);
    update({ [key]: Math.round(v * 10) / 10 });
  };
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    setFromY(e.clientY);
  });
  el.addEventListener('pointermove', (e) => {
    if (el.hasPointerCapture(e.pointerId)) setFromY(e.clientY);
  });
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    const v = s[key] + (e.deltaY < 0 ? 0.5 : -0.5);
    update({ [key]: Math.max(min, Math.min(max, Math.round(v * 10) / 10)) });
  });
  el.addEventListener('dblclick', () => update({ [key]: 0 }));
}

function bindToggle(id, key, onClick) {
  const el = document.getElementById(id);
  el.addEventListener('click', () => (onClick ? onClick() : update({ [key]: !s[key] })));
  updaters.push(() => el.classList.toggle('on', !!s[key]));
}

function bindGainLabel(id, key) {
  const el = document.getElementById(id);
  updaters.push(() => {
    el.innerHTML = `${s[key].toFixed(1)}<small>dB</small>`;
  });
}

// ---------------- Popup menu ----------------

const popup = $('#popup');
const popupBackdrop = $('#popupBackdrop');
let popupAnchor = null;

function renderMenuItems(parent, items) {
  for (const it of items) {
    const d = document.createElement('div');
    if (it.header) {
      d.className = 'ph';
      d.textContent = it.header;
    } else if (it.separator) {
      d.className = 'ps';
    } else {
      d.className = `pi${it.checked ? ' checked' : ''}${it.disabled ? ' disabled' : ''}`;
      d.textContent = it.label;
      d.title = it.label;
      if (!it.disabled) {
        d.addEventListener('click', () => {
          hideMenu();
          it.action?.();
        });
      }
    }
    parent.appendChild(d);
  }
}

let menuResizeLock = false;
let menuSeq = 0;
let miniMenuChain = Promise.resolve();

function miniMenuCall(open, size) {
  const run = miniMenuChain.then(() => bridge.miniMenu(open, size));
  miniMenuChain = run.catch(() => {});
  return run;
}

async function showMenu(anchor, items, opts = {}) {
  if (!popup.classList.contains('hidden') && popupAnchor === anchor) {
    hideMenu();
    return;
  }
  const seq = ++menuSeq;
  popupAnchor = anchor;
  popup.innerHTML = '';
  const isCols = Array.isArray(opts.columns);
  popup.classList.toggle('popup-cols', isCols);
  if (isCols) {
    for (const col of opts.columns) {
      const wrap = document.createElement('div');
      wrap.className = 'pcol';
      renderMenuItems(wrap, [{ header: col.header }, ...col.items]);
      popup.appendChild(wrap);
    }
  } else {
    renderMenuItems(popup, items);
  }
  popupBackdrop.classList.remove('hidden');
  popup.classList.remove('hidden');

  if (isMini) {
    popup.style.visibility = 'hidden';
    popup.style.maxWidth = '320px';
    popup.style.minWidth = '220px';
    popup.style.maxHeight = '360px';
    const pw = Math.ceil(popup.offsetWidth);
    const ph = Math.ceil(popup.scrollHeight);
    popup.style.maxWidth = '';
    popup.style.minWidth = '';
    popup.style.maxHeight = '';
    menuResizeLock = true;
    const layout = await miniMenuCall(true, { width: pw, height: ph });
    menuResizeLock = false;
    if (seq !== menuSeq || !layout || popup.classList.contains('hidden')) return;
    popup.style.visibility = '';
    document.body.classList.add('mini-menu-open');
    document.body.classList.toggle('mini-menu-left', layout.side === 'left');
    popup.style.left = layout.side === 'right' ? '214px' : '6px';
    popup.style.top = '6px';
    popup.style.maxHeight = `${Math.max(80, window.innerHeight - 12)}px`;
    return;
  }

  const r = anchor.getBoundingClientRect();
  const pw = popup.offsetWidth;
  const ph = popup.offsetHeight;
  let x = r.left;
  let y = r.bottom + 4;
  if (x + pw > window.innerWidth - 6) x = Math.max(6, window.innerWidth - pw - 6);
  if (y + ph > window.innerHeight - 6) y = Math.max(6, r.top - ph - 4);
  popup.style.left = `${x}px`;
  popup.style.top = `${y}px`;
}
function hideMenu() {
  menuSeq += 1;
  const wasMiniMenu = isMini && (document.body.classList.contains('mini-menu-open') || popup.style.visibility === 'hidden');
  popup.classList.add('hidden');
  popupBackdrop.classList.add('hidden');
  popup.style.maxHeight = '';
  popup.style.visibility = '';
  popupAnchor = null;
  document.body.classList.remove('mini-menu-open', 'mini-menu-left');
  if (wasMiniMenu) miniMenuCall(false);
}
popupBackdrop.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  hideMenu();
});
window.addEventListener('blur', () => {
  if (!menuResizeLock) hideMenu();
});

// ---------------- Devices ----------------

async function refreshDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  inputs = all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  outputs = all.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications');
  render();
}

const label = (list, id, fallback) => {
  const d = list.find((x) => x.deviceId === id);
  return d ? d.label || fallback : fallback;
};
const defaultOutputLabel = () => outputs.find((d) => d.deviceId === 'default')?.label || 'System Default';

function outputMenuItems(current, onPick, allowNone) {
  const items = [{ header: 'อุปกรณ์เสียงขาออก' }];
  if (allowNone) items.push({ label: 'ไม่ใช้ (ปิด A2)', checked: !current, action: () => onPick('') });
  for (const d of outputs) {
    const isDefault = d.deviceId === 'default';
    // While routed, the default device is VB-CABLE. Using it would feed our own output back in.
    if (isDefault && IS_WIN && winRoute) continue;
    const id = isDefault ? (allowNone ? 'default' : '') : d.deviceId;
    items.push({
      label: d.label || (isDefault ? 'System Default' : 'Output device'),
      checked: allowNone ? current === d.deviceId : current === id,
      action: () => onPick(isDefault && !allowNone ? '' : d.deviceId),
    });
  }
  items.push({ separator: true }, { label: 'รีเฟรชรายการอุปกรณ์', action: refreshDevices });
  return items;
}

async function setOutputA(id) {
  update({ outA: id });
  try {
    await engine.setOutputA(id);
  } catch (err) {
    setStatus('err', `เปลี่ยนอุปกรณ์ A1 ไม่สำเร็จ: ${err.message}`);
  }
  checkRouting();
}

async function setOutputB(id) {
  update({ outB: id });
  try {
    await engine.setOutputB(id);
  } catch (err) {
    setStatus('err', `เปลี่ยนอุปกรณ์ A2 ไม่สำเร็จ: ${err.message}`);
  }
  checkRouting();
}

let tapAvailable = false;
let tapError = '';

async function setSystemAudio() {
  if (!tapAvailable) {
    setStatus('warn', 'เครื่องนี้ดักเสียงทั้งเครื่องอัตโนมัติไม่ได้ ให้ใช้ virtual cable (กด ?)');
    return;
  }
  try {
    tapError = '';
    await engine.useSystemAudio(bridge);
    update({ inputId: '__system__' });
    $('#fileCtl').classList.add('hidden');
    render();
  } catch (err) {
    setStatus('err', `ดักเสียงทั้งเครื่องไม่สำเร็จ: ${err.message}`);
  }
  checkRouting();
}

function onTapStatus(st) {
  if (st.event === 'ready') {
    engine.setTapRate(st.sampleRate);
    tapError = '';
  } else if (st.event === 'error') {
    tapError = st.message;
  }
  checkRouting();
}

// ---------------- Windows: VB-CABLE auto-routing ----------------
// The main process switches the default playback device to "CABLE Input".
// We capture "CABLE Output" and send the processed audio to the real speakers.
// While routed, the 'default' output entry is NOT the speakers (it is CABLE), so it is never used.

let winRoute = null; // { originalName } while NambMix holds the default output

const hasCableOutput = () => inputs.some((d) => /cable output/i.test(d.label));
const normName = (t) => (t || '').toLowerCase().replace(/^default\s*-\s*/, '').replace(/[^a-z0-9]/g, '');

function findRealOutput(name) {
  const want = normName(name);
  if (!want) return null;
  const real = outputs.filter((d) => d.deviceId !== 'default' && !VIRTUAL_RE.test(d.label));
  return (
    real.find((d) => normName(d.label) === want) ||
    real.find((d) => {
      const n = normName(d.label);
      return n && (n.includes(want) || want.includes(n));
    }) ||
    null
  );
}

// A1 must be the real speakers while routed: keep the saved choice if valid, else the original default.
function pickWindowsOutputA() {
  if (!winRoute) return null;
  const saved = outputs.find((d) => d.deviceId === s.outA);
  if (saved && saved.deviceId !== 'default' && !VIRTUAL_RE.test(saved.label)) return saved.deviceId;
  return findRealOutput(winRoute.originalName)?.deviceId || null;
}

async function startWindowsRouting() {
  const cable = inputs.find((d) => /cable output/i.test(d.label));
  if (!cable) {
    setStatus('warn', 'ยังไม่พบ VB-CABLE: ถ้าเพิ่งติดตั้ง ให้รีสตาร์ทเครื่อง 1 ครั้ง ถ้ายังไม่ได้ติดตั้ง กด ? ดูวิธี');
    return false;
  }
  let res;
  try {
    res = await bridge.routeStart();
  } catch (err) {
    setStatus('err', `สลับลำโพงไป VB-CABLE ไม่สำเร็จ: ${err.message}`);
    return false;
  }
  if (!res.ok) {
    const reasons = {
      'no-cable': 'ไม่พบ VB-CABLE: ติดตั้ง VB-CABLE ก่อน แล้วเปิด NambMix ใหม่',
      'no-real-output': 'ไม่พบลำโพงหรือหูฟังจริงในเครื่อง: ต่อลำโพง/หูฟังก่อน แล้วเปิด NambMix ใหม่',
      'set-failed': `สลับลำโพงไป VB-CABLE ไม่สำเร็จ: ${res.message || ''}`,
    };
    setStatus('err', reasons[res.reason] || `สลับลำโพงไป VB-CABLE ไม่สำเร็จ (${res.reason})`);
    return false;
  }
  winRoute = { originalName: res.originalName };
  await setInputDevice(cable.deviceId);
  if (engine.inputMode !== 'device') {
    await stopWindowsRouting();
    return false;
  }
  return true;
}

async function stopWindowsRouting() {
  if (!winRoute) return;
  winRoute = null;
  try {
    await bridge.routeStop();
  } catch (err) {
    setStatus('err', `คืนลำโพงเริ่มต้นไม่สำเร็จ: ${err.message}`);
  }
}

async function setWindowsAuto() {
  if (winRoute) return;
  const ok = await startWindowsRouting();
  if (!ok) return;
  const outId = pickWindowsOutputA();
  if (outId) await setOutputA(outId);
  render();
  checkRouting();
}

async function chooseInput(id) {
  await stopWindowsRouting();
  await setInputDevice(id);
}

async function setInputDevice(id) {
  try {
    await engine.useDevice(id);
    update({ inputId: id });
    $('#fileCtl').classList.add('hidden');
    await refreshDevices();
  } catch (err) {
    setStatus('err', `เปิดอุปกรณ์ขาเข้าไม่ได้: ${err.message}`);
  }
  checkRouting();
}

async function openFile(file) {
  try {
    await engine.useFile(file);
    $('#fileName').textContent = `▶ ${file.name}`;
    $('#filePlay').textContent = '❚❚';
    $('#fileCtl').classList.remove('hidden');
    render();
    checkRouting();
  } catch (err) {
    setStatus('err', `เล่นไฟล์ไม่ได้: ${err.message}`);
  }
}

function inputMenu() {
  const items = [{ header: 'แหล่งเสียงขาเข้า' }];
  if (IS_WIN) {
    items.push({
      label: hasCableOutput() ? 'เสียงทั้งเครื่องอัตโนมัติ (VB-CABLE)' : 'เสียงทั้งเครื่องอัตโนมัติ (ต้องติดตั้ง VB-CABLE ก่อน)',
      checked: !!winRoute,
      disabled: !hasCableOutput() && !winRoute,
      action: setWindowsAuto,
    });
  } else {
    items.push({
      label: tapAvailable ? 'เสียงทั้งเครื่องอัตโนมัติ (System Audio)' : 'เสียงทั้งเครื่องอัตโนมัติ (ใช้ได้บน macOS 14.2+)',
      checked: engine.inputMode === 'system',
      disabled: !tapAvailable,
      action: setSystemAudio,
    });
  }
  items.push({ separator: true });
  for (const d of inputs) {
    const virtual = VIRTUAL_RE.test(d.label);
    items.push({
      label: `${d.label || 'Input device'}${virtual ? '  (virtual)' : ''}`,
      checked: engine.inputMode === 'device' && s.inputId === d.deviceId,
      action: () => chooseInput(d.deviceId),
    });
  }
  if (!inputs.length) items.push({ label: 'ไม่พบอุปกรณ์ขาเข้า', disabled: true });
  items.push(
    { separator: true },
    { label: 'เปิดไฟล์เพลงเพื่อทดสอบ...', checked: engine.inputMode === 'file', action: () => $('#fileInput').click() },
    {
      label: 'หยุดรับเสียง',
      checked: engine.inputMode === 'none',
      action: async () => {
        engine.stopInput();
        await stopWindowsRouting();
        $('#fileCtl').classList.add('hidden');
        render();
        checkRouting();
      },
    },
  );
  return items;
}

// ---------------- Status ----------------

function setStatus(kind, text) {
  const dot = $('#statusDot');
  dot.className = `dot ${kind}`;
  $('#statusText').textContent = text;
}

function checkRouting() {
  if (engine.inputMode === 'none') {
    setStatus('warn', 'ยังไม่ได้เลือกแหล่งเสียง กด INPUT เพื่อเลือก หรือกด ? เพื่อดูวิธีตั้งค่า');
    return;
  }
  if (engine.inputMode === 'file') {
    setStatus('ok', 'กำลังเล่นไฟล์ทดสอบผ่านเอฟเฟกต์');
    return;
  }
  if (engine.inputMode === 'system') {
    if (tapError) {
      setStatus('err', `ดักเสียงทั้งเครื่องไม่สำเร็จ: ${tapError}`);
      return;
    }
    const outLabel = s.outA ? label(outputs, s.outA, '') : defaultOutputLabel();
    setStatus('ok', `ทำงานอัตโนมัติ: เสียงทั้งเครื่อง → NambMix → ${outLabel}`);
    return;
  }
  const inLabel = label(inputs, s.inputId, '');
  const outLabel = s.outA ? label(outputs, s.outA, '') : defaultOutputLabel();
  if (winRoute) {
    setStatus('ok', `ทำงานอัตโนมัติ: เสียงทั้งเครื่อง → NambMix → ${outLabel}`);
    return;
  }
  const key = (t) => t.toLowerCase().replace(/^default - /, '').replace(/\(.*\)/, '').replace(/output|input/g, '').trim();
  if (inLabel && outLabel && VIRTUAL_RE.test(outLabel) && key(inLabel) === key(outLabel)) {
    setStatus('err', 'A1 ส่งเสียงกลับเข้าอุปกรณ์เดียวกับ INPUT จะเกิดเสียงวนซ้ำ ให้เลือก A1 เป็นลำโพง/หูฟังจริง');
    return;
  }
  if (!VIRTUAL_RE.test(inLabel)) {
    setStatus('warn', `กำลังรับเสียงจาก "${inLabel}" ถ้าต้องการปรับเสียงทั้งเครื่องให้ใช้ virtual cable (กด ?)`);
    return;
  }
  setStatus('ok', `ทำงานอยู่: ${inLabel} → NambMix → ${outLabel}`);
}

// ---------------- DFX unit ----------------

function buildFxRows() {
  for (const row of $$('.fx-row')) {
    const key = row.dataset.key;
    const onKey = `${key}On`;
    row.innerHTML = `<button class="fx-pow" title="เปิด/ปิด"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 3v8"/><path d="M17.66 6.34a8 8 0 1 1-11.32 0"/></svg></button><label>${row.dataset.label}</label>
      <input type="range" min="0" max="10" step="0.1" />`;
    const pow = row.querySelector('.fx-pow');
    const range = row.querySelector('input');
    pow.addEventListener('click', () => update({ [onKey]: !s[onKey] }));
    range.addEventListener('input', () => update({ [key]: Number(range.value), [onKey]: true }));
    range.addEventListener('dblclick', () => update({ [key]: 0 }));
    updaters.push(() => {
      if (Number(range.value) !== s[key]) range.value = s[key];
      pow.classList.toggle('on', s[onKey]);
      row.classList.toggle('off', !s[onKey] || !s.fxPower);
    });
  }

  const lcd = $('#lcd');
  updaters.push(() => {
    lcd.innerHTML = ['fidelity', 'ambience', 'surround', 'dynBoost', 'hyperBass']
      .map((k) => `<span class="${s[`${k}On`] && s.fxPower ? '' : 'dim'}">${Math.round(s[k])}</span>`)
      .join('');
  });
}

function buildEqModal() {
  const wrap = $('#eqBands');
  const fmt = (f, i) => {
    if (i === 0) return `${f}Hz`;
    if (i === EQ_FREQS.length - 1) return `${f / 1000}kHz`;
    return f >= 1000 ? `${f / 1000}k` : `${f}`;
  };
  EQ_FREQS.forEach((f, i) => {
    const band = document.createElement('div');
    band.className = 'eq-band';
    band.innerHTML = `<div class="eq-slider" title="0.0 dB"><div class="eq-ticks"></div><div class="eq-groove"><div class="eq-fill"></div></div><div class="eq-thumb"></div></div><div class="f">${fmt(f, i)}</div>`;
    const slider = band.querySelector('.eq-slider');
    const fill = band.querySelector('.eq-fill');
    const thumb = band.querySelector('.eq-thumb');

    const setFromY = (clientY) => {
      const r = slider.getBoundingClientRect();
      const pad = 12;
      const pct = clamp(1 - (clientY - (r.top + pad)) / (r.height - pad * 2), 0, 1);
      const val = Math.round((-12 + pct * 24) * 2) / 2;
      const eq = [...s.eq];
      eq[i] = val;
      update({ eq, eqOn: true });
    };

    slider.addEventListener('pointerdown', (e) => {
      slider.setPointerCapture(e.pointerId);
      setFromY(e.clientY);
      const move = (ev) => setFromY(ev.clientY);
      const up = () => {
        slider.removeEventListener('pointermove', move);
        slider.removeEventListener('pointerup', up);
      };
      slider.addEventListener('pointermove', move);
      slider.addEventListener('pointerup', up);
    });
    slider.addEventListener('dblclick', () => {
      const eq = [...s.eq];
      eq[i] = 0;
      update({ eq });
    });

    updaters.push(() => {
      const val = s.eq[i];
      const pct = clamp((val + 12) / 24, 0, 1);
      const h = Math.round(pct * 100);
      fill.style.height = `${h}%`;
      thumb.style.bottom = `calc(${pct * 100}% - 12px)`;
      slider.title = `${val > 0 ? '+' : ''}${val.toFixed(1)} dB`;
    });
    wrap.appendChild(band);
  });

  const onBtn = $('#eqOnBtn');
  const onText = $('#eqOnText');
  onBtn.addEventListener('click', () => update({ eqOn: !s.eqOn }));
  updaters.push(() => {
    onBtn.classList.toggle('on', s.eqOn);
    onText.textContent = s.eqOn ? 'ON' : 'OFF';
  });
  $('#eqReset').addEventListener('click', () => update({ eq: Array(10).fill(0) }));
}

function applyPreset(p) {
  update({
    fidelity: p.fidelity,
    ambience: p.ambience,
    surround: p.surround,
    dynBoost: p.dynBoost,
    hyperBass: p.hyperBass,
    fidelityOn: p.fidelity > 0,
    ambienceOn: p.ambience > 0,
    surroundOn: p.surround > 0,
    dynBoostOn: p.dynBoost > 0,
    hyperBassOn: p.hyperBass > 0,
    speech: p.speech,
    eq: [...p.eq],
    eqOn: true,
    fxPower: true,
    presetName: p.name,
  });
}

const isRgbSkin = () => Boolean(RGB_MODES[s.skin]);
const isRgbBg = () => Boolean(BG_RGB_MODES[s.bgSkin]);
const isAnyRgb = () => isRgbSkin() || isRgbBg();
const rgbView = { on: false, hue: 195, light: 62 };

function updateRgb(now = performance.now()) {
  const root = document.documentElement.style;
  const energy = clamp(Math.max(meter.inL, meter.inR, meter.aL, meter.aR), 0, 1);

  if (isRgbSkin()) {
    let h = (now * 0.055) % 360;
    let l1 = 64;
    let l2 = 50;
    let spread = 90;

    if (s.skin === 'rgb_breath') {
      h = (now * 0.03) % 360;
      const wave = 0.5 + 0.5 * Math.sin(now * 0.004);
      l1 = 26 + wave * 44;
      l2 = 16 + wave * 36;
    } else if (s.skin === 'rgb_party') {
      const palette = [195, 285, 335, 145, 45, 10];
      const idx = Math.floor(now / 320) % palette.length;
      h = palette[idx];
      const flash = (now % 320) < 160 ? 1 : 0.72;
      l1 = 66 * flash;
      l2 = 52 * flash;
    } else if (s.skin === 'rgb_music') {
      h = ((now * 0.06) + energy * 150) % 360;
      l1 = 30 + energy * 42;
      l2 = 20 + energy * 34;
    } else if (s.skin === 'rgb_cyber') {
      h = 190 + (0.5 + 0.5 * Math.sin(now * 0.0022)) * 145;
      spread = 45;
    } else if (s.skin === 'rgb_ocean') {
      h = 165 + (0.5 + 0.5 * Math.sin(now * 0.0018)) * 65;
      l1 = 56 + 10 * Math.sin(now * 0.003);
      l2 = 42 + 8 * Math.sin(now * 0.003);
      spread = 22;
    } else if (s.skin === 'rgb_fire') {
      h = 5 + (0.5 + 0.5 * Math.sin(now * 0.0035)) * 42;
      l1 = 56 + 12 * Math.sin(now * 0.006);
      l2 = 44 + 10 * Math.sin(now * 0.006);
      spread = 16;
    } else if (s.skin === 'rgb_aurora') {
      h = 130 + (0.5 + 0.5 * Math.sin(now * 0.0015)) * 150;
      l1 = 58 + 10 * Math.sin(now * 0.0025);
      l2 = 44 + 8 * Math.sin(now * 0.0025);
      spread = 38;
    }

    const c = (off, l) => `hsl(${((h + off) % 360).toFixed(1)}, 95%, ${l.toFixed(1)}%)`;
    root.setProperty('--b1', c(0, l1));
    root.setProperty('--b2', c(32, l2));
    root.setProperty('--rgb2', c(spread, l1));
    root.setProperty('--rgb2b', c(spread + 32, l2));
    root.setProperty('--rgb3', c(spread * 2, l1));
    root.setProperty('--rgb3b', c(spread * 2 + 32, l2));
    root.setProperty('--rgb4', c(spread * 3, l1));
    root.setProperty('--rgb4b', c(spread * 3 + 32, l2));
    rgbView.hue = h;
  }

  if (isRgbBg()) {
    let bh = (now * 0.032) % 360;
    let bl = 15;
    let bd = 7.5;
    let b5l = 60;
    let bgSpread = 90;

    if (s.bgSkin === 'bg_rgb_breath') {
      bh = (now * 0.022) % 360;
      const w = 0.5 + 0.5 * Math.sin(now * 0.003);
      bl = 9 + w * 11;
      bd = 4.5 + w * 5.5;
      b5l = 42 + w * 26;
    } else if (s.bgSkin === 'bg_rgb_music') {
      bh = ((now * 0.035) + energy * 140) % 360;
      bl = 10 + energy * 13;
      bd = 5 + energy * 6;
      b5l = 45 + energy * 28;
    } else if (s.bgSkin === 'bg_rgb_aurora') {
      bh = 135 + (0.5 + 0.5 * Math.sin(now * 0.0014)) * 145;
      bl = 14 + 4 * Math.sin(now * 0.0022);
      bd = 7 + 2 * Math.sin(now * 0.0022);
      bgSpread = 45;
    } else if (s.bgSkin === 'bg_rgb_cyber') {
      bh = 195 + (0.5 + 0.5 * Math.sin(now * 0.002)) * 135;
      bl = 15;
      bd = 7.5;
      bgSpread = 50;
    } else if (s.bgSkin === 'bg_rgb_fire') {
      bh = 4 + (0.5 + 0.5 * Math.sin(now * 0.003)) * 38;
      bl = 14 + 5 * Math.sin(now * 0.005);
      bd = 7 + 2.5 * Math.sin(now * 0.005);
      bgSpread = 18;
    }

    const bg3 = (off) => `hsl(${((bh + off) % 360).toFixed(1)}, 82%, ${(bl + 6).toFixed(1)}%)`;
    const bg4 = (off) => `hsl(${((bh + off + 18) % 360).toFixed(1)}, 78%, ${(bd + 3).toFixed(1)}%)`;
    const bg5 = (off) => `hsl(${((bh + off) % 360).toFixed(1)}, 96%, ${b5l.toFixed(1)}%)`;
    root.setProperty('--b3', bg3(0));
    root.setProperty('--b4', bg4(0));
    root.setProperty('--b5', bg5(0));
    root.setProperty('--bg2-3', bg3(bgSpread));
    root.setProperty('--bg2-4', bg4(bgSpread));
    root.setProperty('--bg2-5', bg5(bgSpread));
    root.setProperty('--bg3-3', bg3(bgSpread * 2));
    root.setProperty('--bg3-4', bg4(bgSpread * 2));
    root.setProperty('--bg3-5', bg5(bgSpread * 2));
    root.setProperty('--bg4-3', bg3(bgSpread * 3));
    root.setProperty('--bg4-4', bg4(bgSpread * 3));
    root.setProperty('--bg4-5', bg5(bgSpread * 3));
    if (!isRgbSkin()) rgbView.hue = bh;
  }

  rgbView.on = isAnyRgb();
  rgbView.light = 62;
}

function applySkin() {
  const accent = (SKINS[s.skin] || SKINS.cyber).colors;
  const bg = (BG_SKINS[s.bgSkin] || BG_SKINS.cyber).colors;
  const root = document.documentElement.style;
  document.body.classList.toggle('rgb-multi', isRgbSkin());
  document.body.classList.toggle('rgb-bg-multi', isRgbBg());
  if (!isRgbSkin()) {
    root.setProperty('--b1', accent[0]);
    root.setProperty('--b2', accent[1]);
  }
  if (!isRgbBg()) {
    root.setProperty('--b3', bg[0]);
    root.setProperty('--b4', bg[1]);
    root.setProperty('--b5', bg[2]);
  }
  if (isAnyRgb()) updateRgb();
  else rgbView.on = false;
}

function setMiniMode(mini) {
  isMini = mini;
  hideMenu();
  $('#app').classList.toggle('hidden', mini);
  $('#miniApp').classList.toggle('hidden', !mini);
  bridge.setMode(mini ? 'mini' : 'full');
  render();
}

function mainMenu() {
  return [
    { header: 'NambMix' },
    { label: isMini ? 'ขยายหน้าจอเต็ม (Full Mode)' : 'ย่อเป็นหน้าจอเล็ก (Mini Mode)', action: () => setMiniMode(!isMini) },
    { label: s.fxPower ? 'ปิดเอฟเฟกต์ทั้งหมด (Bypass)' : 'เปิดเอฟเฟกต์', action: () => update({ fxPower: !s.fxPower }) },
    { label: 'เปิดไฟล์เพลงเพื่อทดสอบ...', action: () => $('#fileInput').click() },
    { label: 'รีเฟรชรายการอุปกรณ์', action: refreshDevices },
    { separator: true },
    { label: 'รีเซ็ต Mixer (EQ/Fader/ปุ่ม)', action: () => update({ bass: 0, mid: 0, high: 0, inGain: 0, aGain: 0, bGain: 0, balance: 0, inMono: false, inMute: false, swap: false, aMono: false, bMono: false, aMute: false, bMute: false }) },
    { label: 'รีเซ็ตทุกอย่างเป็นค่าเริ่มต้น', action: () => update({ ...DEFAULTS, eq: [...DEFAULTS.eq], inputId: s.inputId, outA: s.outA, outB: s.outB }) },
    { separator: true },
    { label: 'วิธีตั้งค่า / ช่วยเหลือ', action: openHelp },
  ];
}

// ---------------- Help ----------------

function openHelp() {
  bridge.openHelp();
}

// ---------------- Meters & spectrum ----------------

const BAND_COUNT = 18;
const bands = new Array(BAND_COUNT).fill(0);
const peaks = new Array(BAND_COUNT).fill(0);
const peakHold = new Array(BAND_COUNT).fill(0);
const meter = { inL: 0, inR: 0, aL: 0, aR: 0, bL: 0, bR: 0 };
const toLevel = (p) => Math.max(0, Math.min(1, (20 * Math.log10(Math.max(p, 1e-6)) + 60) / 60));
const BAR_COLORS = [
  '#22d3ee', '#22d3ee', '#26c6f5', '#29b8ff', '#2ea4ff', '#3390ff',
  '#387cff', '#3d6aff', '#4c62ff', '#5c5cff', '#6e56ff', '#7f4eff',
  '#8f48ff', '#9f42ff', '#ad3eff', '#ba3aff', '#c638f5', '#d136eb',
];

function drawSpectrum() {
  const cv = $('#spectrum');
  const g = cv.getContext('2d');
  const W = cv.width;
  const H = cv.height;
  g.clearRect(0, 0, W, H);

  const left = 34;
  const top = 8;
  const bottom = H - 6;
  const dbMarks = [0, -12, -24, -36, -48];
  g.font = 'bold 14px Arial';
  g.textBaseline = 'middle';
  for (const db of dbMarks) {
    const y = top + ((-db) / 48) * (bottom - top);
    g.fillStyle = '#7b96b4';
    g.fillText(String(db), 2, y);
    g.strokeStyle = 'rgba(56,176,255,.16)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(left, y + 0.5);
    g.lineTo(W - 4, y + 0.5);
    g.stroke();
  }

  const bw = (W - left - 8) / BAND_COUNT;
  const segs = 14;
  const sh = (bottom - top) / segs;
  for (let i = 0; i < BAND_COUNT; i++) {
    const x = left + i * bw + 3;
    const w = bw - 6;
    const color = BAR_COLORS[i % BAR_COLORS.length];
    const litCount = Math.round(bands[i] * segs);
    for (let k = 0; k < segs; k++) {
      const sy = bottom - (k + 1) * sh + 2;
      g.fillStyle = k < litCount ? color : 'rgba(56,176,255,.07)';
      g.fillRect(x, sy, w, sh - 3);
    }
    if (peaks[i] > 0.02) {
      const py = bottom - peaks[i] * (bottom - top);
      g.fillStyle = '#ffffff';
      g.fillRect(x, py - 2, w, 2.5);
    }
  }
}

function drawMiniSpectrum() {
  const cv = $('#miniSpectrum');
  const g = cv.getContext('2d');
  const W = cv.width;
  const H = cv.height;
  g.clearRect(0, 0, W, H);

  const bw = W / BAND_COUNT;
  const segs = 10;
  const sh = (H - 4) / segs;
  const rgb = rgbView.on;
  for (let i = 0; i < BAND_COUNT; i++) {
    const x = i * bw + 2;
    const w = bw - 4;
    const litCount = Math.round(bands[i] * segs);
    const hue = (rgbView.hue + i * (360 / BAND_COUNT)) % 360;
    const lit = rgb ? `hsl(${hue.toFixed(1)}, 96%, ${rgbView.light}%)` : '#29c5ff';
    const dim = rgb ? `hsla(${hue.toFixed(1)}, 90%, 48%, .16)` : 'rgba(41,197,255,.1)';
    for (let k = 0; k < segs; k++) {
      const sy = H - 2 - (k + 1) * sh + 2;
      g.fillStyle = k < litCount ? lit : dim;
      g.fillRect(x, sy, w, sh - 3);
    }
  }
}

function drawLed(cv, levels) {
  const g = cv.getContext('2d');
  const W = cv.width;
  const H = cv.height;
  g.fillStyle = '#050c17';
  g.fillRect(0, 0, W, H);
  const segs = 28;
  const pad = 4;
  const cw = (W - pad * 2 - 4 * (levels.length - 1)) / levels.length;
  const sh = (H - pad * 2) / segs;
  levels.forEach((lv, c) => {
    for (let i = 0; i < segs; i++) {
      const f = i / segs;
      const lit = f < lv;
      g.fillStyle = lit ? (f > 0.9 ? '#ff5c6c' : f > 0.75 ? '#38bdf8' : '#22d3ee') : '#0d1b2e';
      g.fillRect(pad + c * (cw + 4), H - pad - (i + 1) * sh + 1, cw, sh - 2);
    }
  });
}

function drawOutDisplay() {
  const cv = $('#outMeter');
  const g = cv.getContext('2d');
  const W = cv.width;
  const H = cv.height;
  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(200,226,255,.35)';
  g.font = 'bold 34px Arial';
  g.textAlign = 'center';
  g.fillText('A', 30, 56);
  g.fillText('B', W - 30, 56);
  g.font = 'bold 9px Arial';
  g.fillStyle = 'rgba(155,183,212,.75)';
  g.fillText('MAIN', 30, 74);
  g.fillText('OUT', 30, 85);
  g.fillText('VIRTUAL', W - 30, 74);
  g.fillText('OUT', W - 30, 85);

  const top = 8;
  const bottom = H - 8;
  const segs = 18;
  const sh = (bottom - top) / segs;
  const bar = (x, lv) => {
    const litCount = Math.round(lv * segs);
    for (let i = 0; i < segs; i++) {
      const f = i / segs;
      const y = bottom - (i + 1) * sh + 1;
      g.fillStyle = i < litCount
        ? (f > 0.9 ? '#ff5c6c' : f > 0.75 ? '#38bdf8' : '#22d3ee')
        : 'rgba(56,176,255,.1)';
      g.fillRect(x, y, 10, sh - 2);
    }
  };
  bar(62, meter.aL);
  bar(75, meter.aR);
  bar(W - 85, meter.bL);
  bar(W - 72, meter.bR);

  g.fillStyle = '#7b96b4';
  g.font = '9px Arial';
  g.textAlign = 'center';
  [0, -12, -24, -36, -48].forEach((db) => {
    const y = top + ((-db) / 48) * (bottom - top);
    g.fillText(`- ${Math.abs(db)} -`, W / 2, y + 3);
  });
}

const ZERO_SPEC = new Array(BAND_COUNT).fill(0);
let uiVisible = true;
let lastFrameTs = 0;
let lastRgbTs = 0;
const FRAME_MS = 33; // ~30 FPS UI redraw (smooth visuals, half the CPU/GPU load)
const RGB_MS = 66;   // ~15 FPS CSS variable update for RGB themes

if (bridge.onVisibility) {
  bridge.onVisibility((v) => { uiVisible = !!v; });
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) uiVisible = true;
});

function tick(now = performance.now()) {
  if (!uiVisible || document.hidden) {
    setTimeout(() => requestAnimationFrame(tick), 250);
    return;
  }
  if (now - lastFrameTs < FRAME_MS) {
    requestAnimationFrame(tick);
    return;
  }
  lastFrameTs = now;

  const lv = engine.levels();
  const decay = 0.78;
  for (const k of Object.keys(meter)) meter[k] = Math.max(toLevel(lv[k]), meter[k] * decay);

  const spec = engine.inputMode === 'none' ? ZERO_SPEC : engine.spectrum(BAND_COUNT);
  for (let i = 0; i < BAND_COUNT; i++) {
    const v = spec[i];
    bands[i] = v > bands[i] ? bands[i] + (v - bands[i]) * 0.65 : bands[i] * 0.8 + v * 0.2;
    if (bands[i] >= peaks[i]) {
      peaks[i] = bands[i];
      peakHold[i] = 10;
    } else if (peakHold[i] > 0) {
      peakHold[i]--;
    } else {
      peaks[i] = Math.max(bands[i], peaks[i] - 0.03);
    }
  }

  if (isAnyRgb() && now - lastRgbTs >= RGB_MS) {
    lastRgbTs = now;
    updateRgb();
  }
  if (isMini) {
    drawMiniSpectrum();
  } else {
    drawSpectrum();
    drawLed($('#inMeter'), [meter.inL, meter.inR]);
    drawOutDisplay();
  }
  requestAnimationFrame(tick);
}

// ---------------- Wire up ----------------

function wire() {
  $$('.knob').forEach(makeKnob);
  $$('.fader').forEach((el) => makeFader(el));
  bindGainLabel('inGainVal', 'inGain');
  bindGainLabel('aGainVal', 'aGain');
  bindGainLabel('bGainVal', 'bGain');

  bindToggle('sendA', 'sendA');
  bindToggle('sendB', 'sendB');
  bindToggle('sendA2', 'sendA');
  bindToggle('sendB2', 'sendB');
  bindToggle('inMono', 'inMono');
  bindToggle('swap', 'swap');
  bindToggle('inMute', 'inMute');
  bindToggle('aMono', 'aMono');
  bindToggle('bMono', 'bMono');
  bindToggle('aMute', 'aMute');
  bindToggle('bMute', 'bMute');
  bindToggle('limiterA', 'aLimit');
  bindToggle('limiterB', 'bLimit');

  // Monitoring Synchro Delay (OUT A1 / OUT A2)
  function bindDelayBox(id, key) {
    const el = $(`#${id}`);
    const fmt = (v) => `${Number(v || 0).toFixed(2)} ms`;
    const setMs = (v) => update({ [key]: clamp(Math.round(v * 100) / 100, 0, 500) });
    const commit = () => {
      const n = parseFloat(el.value.replace(/[^0-9.\-]/g, ''));
      setMs(Number.isFinite(n) ? n : 0);
      el.value = fmt(s[key]);
    };
    el.addEventListener('focus', () => {
      el.value = String(Number(s[key] || 0).toFixed(2));
      el.select();
    });
    el.addEventListener('blur', commit);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { commit(); el.blur(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setMs((s[key] || 0) + (e.shiftKey ? 10 : 1)); el.value = String(Number(s[key]).toFixed(2)); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setMs((s[key] || 0) - (e.shiftKey ? 10 : 1)); el.value = String(Number(s[key]).toFixed(2)); }
    });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      setMs((s[key] || 0) + (e.deltaY < 0 ? step : -step));
    }, { passive: false });
    el.addEventListener('dblclick', () => { setMs(0); el.blur(); });
    $(`#${id}Up`).addEventListener('click', (e) => setMs((s[key] || 0) + (e.shiftKey ? 10 : 1)));
    $(`#${id}Down`).addEventListener('click', (e) => setMs((s[key] || 0) - (e.shiftKey ? 10 : 1)));
    updaters.push(() => {
      if (document.activeElement !== el) el.value = fmt(s[key]);
    });
  }
  bindDelayBox('aDelay', 'aDelay');
  bindDelayBox('bDelay', 'bDelay');
  bindToggle('btnSpeech', 'speech');
  bindToggle('btnStripEq', 'eqOn');
  bindToggle('btnEq', 'eqOn', () => $('#eqModal').classList.remove('hidden'));

  const spk = $('#btnSpeakers');
  const hp = $('#btnHeadphones');
  spk.addEventListener('click', () => update({ headphones: false }));
  hp.addEventListener('click', () => update({ headphones: true }));
  updaters.push(() => {
    spk.classList.toggle('on', !s.headphones);
    hp.classList.toggle('on', s.headphones);
  });

  const power = $('#btnPower');
  power.addEventListener('click', () => update({ fxPower: !s.fxPower }));
  updaters.push(() => power.classList.toggle('off', !s.fxPower));

  // Balance pad
  const pad = $('#balancePad');
  const dot = $('#padDot');
  const setBal = (clientX) => {
    const r = pad.getBoundingClientRect();
    const b = ((clientX - r.left) / r.width) * 2 - 1;
    update({ balance: Math.round(Math.max(-1, Math.min(1, b * 1.15)) * 20) / 20 });
  };
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    setBal(e.clientX);
  });
  pad.addEventListener('pointermove', (e) => {
    if (pad.hasPointerCapture(e.pointerId)) setBal(e.clientX);
  });
  pad.addEventListener('dblclick', () => update({ balance: 0 }));
  updaters.push(() => {
    dot.style.left = `${50 + s.balance * 40}%`;
  });

  buildFxRows();
  buildEqModal();

  // Top bar & mini mode
  $('#btnMin').addEventListener('click', () => bridge.minimize());
  $('#btnDfxMin').addEventListener('click', () => bridge.minimize());
  $('#btnClose').addEventListener('click', () => bridge.close());
  $('#btnHelp').addEventListener('click', openHelp);
  $('#btnMini').addEventListener('click', () => setMiniMode(true));
  $('#btnTopMini').addEventListener('click', () => setMiniMode(true));
  $('#miniExpand').addEventListener('click', () => setMiniMode(false));
  $('#miniMin').addEventListener('click', () => bridge.minimize());

  const menuBtns = [
    'btnMenu', 'btnInput', 'selA1', 'selA2', 'btnPresets', 'btnDfxMenu', 'btnSkins',
    'miniA1', 'miniA2', 'miniPresets',
  ];
  menuBtns.forEach((id) => document.getElementById(id).setAttribute('data-menu', ''));
  const openMainMenu = (e) => showMenu(e.currentTarget, mainMenu());
  const openInputMenu = async (e) => {
    const anchor = e.currentTarget;
    await refreshDevices();
    showMenu(anchor, inputMenu());
  };
  const openA1Menu = async (e) => {
    const anchor = e.currentTarget;
    await refreshDevices();
    showMenu(anchor, outputMenuItems(s.outA, setOutputA, false));
  };
  const openA2Menu = async (e) => {
    const anchor = e.currentTarget;
    await refreshDevices();
    showMenu(anchor, outputMenuItems(s.outB, setOutputB, true));
  };
  const openPresetsMenu = (e) =>
    showMenu(e.currentTarget, [{ header: 'Presets' }, ...PRESETS.map((p) => ({ label: p.name, checked: s.presetName === p.name, action: () => applyPreset(p) }))]);
  const openSkinsMenu = (e) =>
    showMenu(e.currentTarget, null, {
      columns: [
        {
          header: 'สีปุ่ม / แถบสไลด์',
          items: Object.entries(SKINS).map(([id, sk]) => ({ label: sk.title, checked: s.skin === id, action: () => update({ skin: id }) })),
        },
        {
          header: 'ไฟ RGB ปุ่ม / เส้น',
          items: Object.entries(RGB_MODES).map(([id, m]) => ({ label: m.title, checked: s.skin === id, action: () => update({ skin: id }) })),
        },
        {
          header: 'สีพื้นหลัง / เส้นขอบ',
          items: Object.entries(BG_SKINS).map(([id, bg]) => ({ label: bg.title, checked: (s.bgSkin || 'cyber') === id, action: () => update({ bgSkin: id }) })),
        },
        {
          header: 'ไฟ RGB พื้นหลัง',
          items: Object.entries(BG_RGB_MODES).map(([id, m]) => ({ label: m.title, checked: s.bgSkin === id, action: () => update({ bgSkin: id }) })),
        },
      ],
    });

  $('#btnMenu').addEventListener('click', openMainMenu);
  $('#btnDfxMenu').addEventListener('click', openMainMenu);
  $('#miniMenu').addEventListener('click', () => setMiniMode(false));
  $('#btnInput').addEventListener('click', openInputMenu);
  $('#selA1').addEventListener('click', openA1Menu);
  $('#miniA1').addEventListener('click', openA1Menu);
  $('#selA2').addEventListener('click', openA2Menu);
  $('#miniA2').addEventListener('click', openA2Menu);
  $('#btnPresets').addEventListener('click', openPresetsMenu);
  $('#miniPresets').addEventListener('click', openPresetsMenu);
  $('#btnSkins').addEventListener('click', openSkinsMenu);

  // Mini mode toggles
  const mPower = $('#miniPower');
  const mSpk = $('#miniSpeakers');
  const mHp = $('#miniHeadphones');
  const mMusic = $('#miniMusic');
  const mEq = $('#miniEq');
  const m3D = $('#mini3D');
  const mMute = $('#miniMute');
  const mOff = $('#miniOffLabel');
  mPower.addEventListener('click', () => update({ fxPower: !s.fxPower }));
  mSpk.addEventListener('click', () => update({ headphones: false }));
  mHp.addEventListener('click', () => update({ headphones: true }));
  mMusic.addEventListener('click', () => update({ speech: false }));
  m3D.addEventListener('click', () => update({ surroundOn: !s.surroundOn, surround: s.surround > 0 ? s.surround : 5 }));
  mMute.addEventListener('click', () => {
    const allMuted = s.aMute && s.bMute;
    update({ aMute: !allMuted, bMute: !allMuted });
  });
  mEq.addEventListener('click', () => {
    setMiniMode(false);
    $('#eqModal').classList.remove('hidden');
  });
  updaters.push(() => {
    mPower.classList.toggle('off', !s.fxPower);
    mOff.classList.toggle('hidden', s.fxPower);
    mSpk.classList.toggle('on', !s.headphones);
    mHp.classList.toggle('on', s.headphones);
    mMusic.classList.toggle('on', !s.speech);
    mEq.classList.toggle('on', s.eqOn);
    m3D.classList.toggle('on', s.surroundOn && s.fxPower);
    mMute.classList.toggle('muted', s.aMute && s.bMute);
    $('#miniA1').classList.toggle('on', s.sendA);
    $('#miniA2').classList.toggle('on', s.sendB && !!s.outB);
  });
  updaters.push(() => {
    $('#presetName').textContent = s.presetName;
    applySkin();
  });

  // Modals
  $$('.modal').forEach((m) => {
    m.addEventListener('click', (e) => {
      if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden');
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $$('.modal').forEach((m) => m.classList.add('hidden'));
      hideMenu();
    }
  });

  // File test player
  $('#fileInput').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) openFile(f);
    e.target.value = '';
  });
  $('#filePlay').addEventListener('click', () => {
    const el = engine.fileEl;
    if (!el) return;
    if (el.paused) {
      el.play();
      $('#filePlay').textContent = '❚❚';
    } else {
      el.pause();
      $('#filePlay').textContent = '▶';
    }
  });

  // Hardware labels
  updaters.push(() => {
    $('#a1Name').textContent = s.outA ? label(outputs, s.outA, 'อุปกรณ์ไม่พร้อมใช้งาน') : defaultOutputLabel();
    $('#a2Name').textContent = s.outB ? label(outputs, s.outB, 'อุปกรณ์ไม่พร้อมใช้งาน') : '— (ไม่ได้ใช้)';
    $('#selA1').classList.toggle('on', s.sendA);
    $('#selA2').classList.toggle('on', s.sendB && !!s.outB);
    let inText = 'ยังไม่ได้เลือก';
    if (engine.inputMode === 'system') inText = 'เสียงทั้งเครื่อง (อัตโนมัติ)';
    if (engine.inputMode === 'device') inText = winRoute ? 'เสียงทั้งเครื่อง (อัตโนมัติ)' : label(inputs, s.inputId, 'Input device');
    if (engine.inputMode === 'file') inText = 'ไฟล์เพลง (ทดสอบ)';
    $('#inName').textContent = inText;
    const khz = engine.sampleRate / 1000;
    $('#rateInfo').textContent = `${Number.isInteger(khz) ? khz : khz.toFixed(1)}kHz | ${engine.bufferSize || 256}`;
  });

  navigator.mediaDevices.addEventListener('devicechange', async () => {
    await refreshDevices();
    checkRouting();
  });
}

async function boot() {
  wire();
  render();
  try {
    await engine.init();
    engine.apply(s);
    await refreshDevices();

    // Auto-start system audio capture unless the user explicitly picked a hardware/virtual input.
    tapAvailable = bridge.tapAvailable ? await bridge.tapAvailable() : false;
    if (bridge.onTapStatus) bridge.onTapStatus(onTapStatus);
    const savedDevice = s.inputId && s.inputId !== '__system__' && inputs.some((d) => d.deviceId === s.inputId);
    if (IS_WIN) {
      // Windows: route through VB-CABLE automatically, the same way macOS captures system audio.
      const routed = await startWindowsRouting();
      if (!routed && savedDevice) await setInputDevice(s.inputId);
    } else if (savedDevice) {
      await setInputDevice(s.inputId);
    } else if (tapAvailable) {
      await setSystemAudio();
    } else {
      const cable = inputs.find((d) => VIRTUAL_RE.test(d.label));
      if (cable) await setInputDevice(cable.deviceId);
    }

    // Never default A1 to the virtual cable itself.
    let outA = outputs.some((d) => d.deviceId === s.outA) ? s.outA : '';
    if (winRoute) outA = pickWindowsOutputA() || outA;
    if (!outA && VIRTUAL_RE.test(defaultOutputLabel())) {
      outA = outputs.find((d) => d.deviceId !== 'default' && !VIRTUAL_RE.test(d.label))?.deviceId || '';
    }
    await setOutputA(outA);
    if (s.outB && outputs.some((d) => d.deviceId === s.outB)) await setOutputB(s.outB);
    else update({ outB: '' });

    render();
    checkRouting();
    if (IS_WIN && !winRoute && !hasCableOutput()) {
      setStatus('warn', 'ยังไม่พบ VB-CABLE: ถ้าเพิ่งติดตั้ง ให้รีสตาร์ทเครื่อง 1 ครั้ง ถ้ายังไม่ได้ติดตั้ง กด ? ดูวิธี');
    }
    if (engine.inputMode === 'none' && !localStorage.getItem('nambmix.helpShown')) {
      localStorage.setItem('nambmix.helpShown', '1');
      openHelp();
    }
  } catch (err) {
    setStatus('err', `เริ่มระบบเสียงไม่สำเร็จ: ${err.message}`);
  }
  requestAnimationFrame(tick);
}

boot();
