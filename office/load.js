'use strict';

const LOAD_MS = 4000, ROW_H = 40, BAR_H = 38, LEFT_H = 32, STIFFNESS = 190, DAMPING = 26, MOTION_STEP = 1 / 120;
const MIB = 1024 * 1024, GIB = 1024 * MIB, DISK_SCALE = 500 * MIB, WEIGHT_SCALE = 0.25;
const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const rowsEl = elementById('rows'), noteEl = elementById('note'), metersEl = [...document.querySelectorAll('.meter')];

const newSpring = (v, grain, travels) => ({ v, to: v, speed: 0, grain, travels: !!travels });
const stepSpring = function (s, dt) {
  if (s.travels && calmMotion.matches) { s.v = s.to; s.speed = 0; }
  for (let left = dt; left > 1e-6 && (s.v !== s.to || s.speed !== 0); left -= MOTION_STEP) {
    const h = Math.min(left, MOTION_STEP);
    s.speed += ((s.to - s.v) * STIFFNESS - s.speed * DAMPING) * h;
    s.v += s.speed * h;
    if (Math.abs(s.to - s.v) < s.grain && Math.abs(s.speed) < s.grain * 10) { s.v = s.to; s.speed = 0; }
  }
  return s.v !== s.to;
};

const cpuLabel = (v) => Math.round(Math.max(0, v)) + '%';
const memoryLabel = (v) => (v >= GIB ? (v / GIB).toFixed(1) + ' GB' : Math.max(0, Math.round(v / MIB)) + ' MB');
const diskLabel = (v) => (v < 0.05 * MIB ? '0' : (v / MIB).toFixed(1) + ' MB/s');
const write = function (el, value) { if (el.textContent !== value) el.textContent = value; };
const make = function (tag, className, parent) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  parent.appendChild(el);
  return el;
};

const MARK = 'Mergestorm machine', MARK_STRIPES = [[1, 0, 10.5], [0, 2, 9], [1, 4, 6], [2.5, 6, 5.5], [4.5, 8, 3], [6, 10, 1]];
const newMark = function () {
  const space = 'http://www.w3.org/2000/svg', el = document.createElementNS(space, 'svg');
  el.setAttribute('viewBox', '0 0 11.5 11');
  el.setAttribute('class', 'storm');
  el.setAttribute('aria-hidden', 'true');
  for (const [x, y, width] of MARK_STRIPES) {
    const stripe = document.createElementNS(space, 'rect');
    for (const [name, value] of Object.entries({ x, y, width, height: 1 })) stripe.setAttribute(name, String(value));
    el.appendChild(stripe);
  }
  return el;
};
const paintSlot = function (el, value) {
  if (el.textContent === value) return;
  el.textContent = value;
  const part = value.split(' · ').find((words) => words.endsWith(MARK));
  if (!part) return;
  const at = value.indexOf(part), brand = document.createElement('b');
  brand.append(newMark(), part);
  el.replaceChildren(value.slice(0, at), brand, value.slice(at + part.length));
};
const newSlot = function (el) { return { now: make('span', '', el), old: make('span', '', el), mix: newSpring(1, 0.01) }; };
const fillSlot = function (slot, value, animate) {
  if (slot.now.textContent === value) return;
  paintSlot(slot.old, animate ? slot.now.textContent || '' : '');
  paintSlot(slot.now, value);
  slot.mix.v = animate ? 0 : 1;
  slot.mix.to = 1;
};
const showSlot = function (slot) {
  slot.now.style.opacity = String(slot.mix.v);
  slot.old.style.opacity = String(1 - slot.mix.v);
  if (slot.mix.v === 1) write(slot.old, '');
};

const newRow = function (id, y) {
  const el = document.createElement('li');
  el.className = 'row';
  const cool = make('i', 'fill', el), hot = make('i', 'fill', el), line = make('div', 'line', el);
  const name = newSlot(make('span', 'slot', line));
  const cells = [make('span', '', line), make('span', '', line), make('span', '', line)];
  const what = newSlot(make('span', 'slot what', line));
  const strip = make('div', 'left', el), button = make('button', 'stop', strip), stop = newSlot(make('span', 'slot', button)), left = newSlot(make('span', 'slot', strip));
  button.setAttribute('type', 'button');
  strip.inert = true;
  fillSlot(stop, 'Stop', false);
  return { id, el, cool, hot, cells, name, what, strip, left, button, stop, leftId: '', stoppedId: '', stopping: false, open: newSpring(0, 0.1, true), leaving: false, hasDisk: false, y: newSpring(y, 0.1, true), shown: newSpring(0, 0.01), fill: newSpring(0, 0.002, true), heat: newSpring(0, 0.01), cpu: newSpring(0, 0.3), memory: newSpring(0, MIB / 2), disk: newSpring(0, MIB / 50) };
};
const newMeter = (el) => ({ value: el.children[1], bar: el.children[2].children[0], share: newSpring(0, 0.002, true), amount: newSpring(0, 0.02) });
const LOAD = { rows: new Map(TYPE_ONLY ? [['', newRow('', 0)]] : []), order: '', height: newSpring(0, 0.1, true), meters: metersEl.map(newMeter), note: newSpring(0, 0.01), view: TYPE_ONLY ? { machine: { cores: 0, memory: 0 }, total: { cpu: 0, memory: 0, disk: TYPE_ONLY ? 0 : null }, sessions: [{ id: '', name: '', project: '', cpu: 0, memory: 0, disk: TYPE_ONLY ? 0 : null, doing: [''], left: TYPE_ONLY ? { id: '', text: '' } : null, heavy: false, weight: 0 }] } : null, asking: false, timer: 0 };

const showRow = function (row) {
  row.el.style.transform = `translateY(${row.y.v.toFixed(2)}px)`;
  row.el.style.opacity = String(row.shown.v);
  row.cool.style.transform = row.hot.style.transform = `scaleX(${Math.max(0, row.fill.v).toFixed(4)})`;
  row.hot.style.opacity = String(row.heat.v);
  write(row.cells[0], cpuLabel(row.cpu.v));
  write(row.cells[1], memoryLabel(row.memory.v));
  write(row.cells[2], row.hasDisk ? diskLabel(row.disk.v) : '-');
  row.el.style.height = (BAR_H + Math.max(0, row.open.v)).toFixed(2) + 'px';
  for (const slot of [row.name, row.what, row.left, row.stop]) showSlot(slot);
};
const showMeters = function () {
  const v = LOAD.view;
  LOAD.meters.forEach((m, i) => {
    m.bar.style.transform = `scaleX(${clamp(m.share.v, 0, 1).toFixed(4)})`;
    if (!v) { write(m.value, ''); return; }
    const amount = Math.max(0, m.amount.v);
    write(m.value, i === 0 ? `${amount.toFixed(1)} of ${v.machine.cores} cores` : i === 1 ? `${amount.toFixed(1)} of ${Math.round(v.machine.memory / GIB)} GB` : v.total.disk === null ? '-' : amount.toFixed(1) + ' MB/s');
  });
};

const stepLoad = function (dt) {
  let moving = false;
  const step1 = (s) => { if (stepSpring(s, dt)) moving = true; };
  for (const row of [...LOAD.rows.values()]) {
    for (const s of [row.y, row.shown, row.fill, row.heat, row.cpu, row.memory, row.disk, row.name.mix, row.what.mix, row.left.mix, row.stop.mix, row.open]) step1(s);
    if (row.leaving && row.shown.v === 0) { row.el.remove(); LOAD.rows.delete(row.id); } else showRow(row);
  }
  for (const m of LOAD.meters) { step1(m.share); step1(m.amount); }
  step1(LOAD.height);
  step1(LOAD.note);
  rowsEl.style.height = LOAD.height.v.toFixed(1) + 'px';
  noteEl.style.opacity = String(LOAD.note.v);
  showMeters();
  return moving;
};

const noteLoad = function (message) {
  if (message) write(noteEl, message);
  LOAD.note.to = message ? 1 : 0;
  wakeMotion();
};

const setLeft = function (row, left, name, fresh) {
  if (!row.stopping && row.open.v === 0) fillSlot(row.stop, 'Stop', false);
  if (left) {
    row.leftId = left.id;
    fillSlot(row.left, 'Left over: ' + left.text, row.open.v > 0);
    row.button.setAttribute('aria-label', `Stop what ${name} left over: ${left.text}`);
  }
  row.open.to = left ? LEFT_H : 0;
  if (fresh) row.open.v = row.open.to;
  row.strip.inert = !left;
};
const askStop = async function (id) {
  if (DEMO) { await new Promise((r) => { window.setTimeout(r, DEMO_STOP_MS); }); demoStopped.add(id); return 'stopped'; }
  const r = await fetch('stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
  return r.ok ? 'stopped' : r.status === 409 ? 'changed' : 'failed';
};
const stopLeft = async function (row) {
  if (row.stopping || !row.open.to) return;
  const id = row.leftId;
  row.stopping = true;
  fillSlot(row.stop, 'Stopping', true);
  wakeMotion();
  const result = await askStop(id).catch(() => 'failed');
  row.stopping = false;
  if (result === 'stopped') row.stoppedId = id;
  else fillSlot(row.stop, result === 'changed' ? 'Stop' : 'Try again', true);
  if (LOAD.view) setLoad(LOAD.view);
  if (result !== 'failed') pollLoad();
};
const wireStop = function (row) { row.button.addEventListener('click', () => { stopLeft(row); }); };

const setLoad = function (view) {
  LOAD.view = view;
  const present = new Set(view.sessions.map((s) => s.id));
  const scale = Math.max(WEIGHT_SCALE, view.sessions.length ? view.sessions[0].weight : 0);
  let top = 0;
  for (const s of view.sessions) {
    let row = LOAD.rows.get(s.id);
    const fresh = !row;
    if (!row) { row = newRow(s.id, top); LOAD.rows.set(s.id, row); wireStop(row); }
    row.leaving = false;
    row.hasDisk = s.disk !== null;
    row.y.to = top; row.shown.to = 1; row.fill.to = Math.min(1, s.weight / scale); row.heat.to = s.heavy ? 1 : 0;
    row.cpu.to = s.cpu; row.memory.to = s.memory; row.disk.to = s.disk ?? 0;
    if (fresh) { row.cpu.v = s.cpu; row.memory.v = s.memory; row.disk.v = s.disk ?? 0; }
    fillSlot(row.name, s.name, !fresh);
    fillSlot(row.what, [s.heavy ? 'Heavy' : '', ...s.doing, s.project].filter(Boolean).join(' · '), !fresh);
    row.el.setAttribute('aria-label', `${s.name}, ${[...s.doing, s.project].filter(Boolean).join(', ')}, CPU ${cpuLabel(s.cpu)}, memory ${memoryLabel(s.memory)}${s.disk === null ? '' : ', disk ' + diskLabel(s.disk)}${s.heavy ? ', heavy' : ''}`);
    setLeft(row, s.left && s.left.id !== row.stoppedId ? s.left : null, s.name, fresh);
    top += ROW_H + row.open.to;
  }
  for (const row of LOAD.rows.values()) if (!present.has(row.id)) { row.leaving = true; row.shown.to = 0; }
  const order = view.sessions.map((s) => s.id).join();
  if (order !== LOAD.order) {
    LOAD.order = order;
    const focused = document.activeElement;
    for (const s of view.sessions) { const row = LOAD.rows.get(s.id); if (row) rowsEl.appendChild(row.el); }
    if (focused instanceof HTMLElement && focused !== document.activeElement && rowsEl.contains(focused)) focused.focus({ preventScroll: true });
  }
  LOAD.height.to = top;
  const { machine, total } = view;
  [[total.cpu / (machine.cores * 100), total.cpu / 100], [total.memory / machine.memory, total.memory / GIB], [(total.disk ?? 0) / DISK_SCALE, (total.disk ?? 0) / MIB]].forEach(([share, amount], i) => { LOAD.meters[i].share.to = share; LOAD.meters[i].amount.to = amount; });
  noteLoad(view.sessions.length ? '' : 'No sessions are running.');
};

const clearLoad = function () {
  for (const row of LOAD.rows.values()) row.el.remove();
  LOAD.rows.clear();
  LOAD.order = ''; LOAD.view = null;
  LOAD.height.v = LOAD.height.to = 0;
};

const pollLoad = async function () {
  if (document.hidden || LOAD.asking || VIEW.now !== 'load') return;
  if (DEMO) { setLoad(demoLoad()); return; }
  if (!SERVER) { noteLoad('Run node scan.mjs to see what your sessions use.'); return; }
  if (!LOAD.view) noteLoad('Measuring...');
  LOAD.asking = true;
  const gen = setGen;
  try {
    const r = await fetch('load.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('load ' + r.status);
    const view = await r.json();
    if (gen === setGen) setLoad(view);
  } catch {
    noteLoad('Offline. Run node scan.mjs.');
  } finally {
    LOAD.asking = false;
  }
};

const loadSnapshot = () => ({ rows: [...LOAD.rows.values()].map((r) => ({ id: r.id, name: r.name.now.textContent, what: r.what.now.textContent, left: r.open.to ? r.left.now.textContent : '', stop: r.stop.now.textContent, stopMix: r.stop.mix.v, open: r.open.v, cells: r.cells.map((c) => c.textContent), y: r.y.v, to: r.y.to, shown: r.shown.v, fill: r.fill.v, heat: r.heat.v, leaving: r.leaving })).sort((a, b) => a.to - b.to), note: LOAD.note.to ? noteEl.textContent : '' });
