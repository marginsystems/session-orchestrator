'use strict';

const TAB_W = 88, SLIDE = 24;
const VIEWS = ['agents', 'load'];
const VIEW = { now: 'agents', mix: newSpring(0, 0.002), slide: newSpring(0, 0.002, true) };
const loadEl = elementById('load'), markEl = elementById('mark'), tabsEl = elementById('tabs');
const tabEls = VIEWS.map((name) => elementById('tab-' + name));
document.body.classList.toggle('bare', !HUD);

const showTabs = function () {
  const mix = VIEW.mix.v, slide = VIEW.slide.v;
  const pose = (el, shown, shift) => {
    el.style.visibility = shown > 0 ? 'visible' : 'hidden';
    el.style.opacity = shown < 1 ? String(Math.max(0, shown)) : '';
    el.style.transform = shift && shown < 1 ? `translateX(${shift.toFixed(2)}px)` : '';
  };
  pose(stageEl, 1 - mix, -slide * SLIDE);
  pose(loadEl, mix, (1 - slide) * SLIDE);
  loadEl.style.opacity = String(clamp(mix, 0, 1));
  const left = (tabsEl.clientWidth - TAB_W * VIEWS.length) / 2 + slide * TAB_W;
  markEl.style.visibility = 'visible';
  markEl.style.transform = `translateX(${left.toFixed(2)}px)`;
};

const stepMotion = function (dt) {
  const moved = [stepSpring(VIEW.mix, dt), stepSpring(VIEW.slide, dt)].includes(true);
  showTabs();
  return stepLoad(dt) || moved;
};
let motionFrame = 0, motionLast = 0;
const runMotion = function (now) {
  const dt = Math.min(0.05, Math.max(0, now - motionLast) / 1000);
  motionLast = now;
  motionFrame = stepMotion(dt) ? requestAnimationFrame(runMotion) : 0;
};
const wakeMotion = function () {
  if (window['__officeHold'] === true || motionFrame) return;
  motionLast = performance.now();
  motionFrame = requestAnimationFrame(runMotion);
};

const showView = function (name) {
  if (VIEW.now === name || !VIEWS.includes(name)) return;
  if (UI.settings) closeSettings();
  VIEW.now = name;
  VIEW.mix.to = VIEW.slide.to = VIEWS.indexOf(name);
  tabEls.forEach((el, i) => { el.setAttribute('aria-selected', String(VIEWS[i] === name)); el.tabIndex = VIEWS[i] === name ? 0 : -1; });
  stageEl.inert = name !== 'agents';
  loadEl.inert = name !== 'load';
  history.replaceState(null, '', location.pathname + location.search + (name === 'load' ? '#load' : ''));
  clearInterval(LOAD.timer);
  if (name === 'load') { LOAD.timer = window.setInterval(pollLoad, LOAD_MS); pollLoad(); }
  UI.dirty = true;
  renderUi(S.t);
  wakeMotion();
};
const restoreView = function () { if (HUD && location.hash === '#load') showView('load'); };

tabEls.forEach((el, i) => {
  el.addEventListener('click', () => showView(VIEWS[i]));
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = (i + (e.key === 'ArrowRight' ? 1 : VIEWS.length - 1)) % VIEWS.length;
    showView(VIEWS[next]);
    tabEls[next].focus();
  });
});
window.addEventListener('resize', showTabs);
loadEl.inert = true;
showTabs();
