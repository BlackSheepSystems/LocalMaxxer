import { h } from './dom.js';

export function initTips(): void {
  const tip = h('div', { class: 'tip', role: 'tooltip' });
  document.body.append(tip);
  let target: HTMLElement | null = null;
  let timer: number | undefined;

  const hide = () => {
    window.clearTimeout(timer);
    tip.classList.remove('on');
    target = null;
  };

  const labelShown = (el: HTMLElement) => {
    const l = el.querySelector<HTMLElement>('.side-label, .nav-label, .sp-tab-label, .ctl-icon-label');
    return !!l && l.offsetParent !== null && l.offsetWidth > 0;
  };

  const place = () => {
    if (!target) return;
    const r = target.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const gap = 8;
    const rail = !!target.closest('.app.rail:not(.rail-open) .sidebar');
    let x: number;
    let y: number;
    if (rail) {
      x = r.right + gap + 2;
      y = r.top + r.height / 2 - th / 2;
    } else {
      x = r.left + r.width / 2 - tw / 2;
      const below = r.bottom + gap;
      const above = r.top - gap - th;
      y = r.top > window.innerHeight * 0.6 || below + th > window.innerHeight - 4 ? above : below;
      if (y < 4) y = below;
    }
    x = Math.max(6, Math.min(window.innerWidth - tw - 6, x));
    y = Math.max(4, Math.min(window.innerHeight - th - 4, y));
    tip.style.setProperty('left', `${Math.round(x)}px`);
    tip.style.setProperty('top', `${Math.round(y)}px`);
  };

  const show = () => {
    if (!target || !target.isConnected) return;
    const text = target.dataset.tip;
    if (!text || labelShown(target) || target.closest('.ipop.open')) return;
    tip.textContent = text;
    tip.classList.add('on');
    place();
  };

  document.addEventListener('mouseover', (e) => {
    const el = (e.target as Element | null)?.closest?.('[data-tip], [title]') as HTMLElement | null;
    if (el === target) return;
    hide();
    if (!el || el.closest('.tip')) return;
    const t = el.getAttribute('title');
    if (t !== null) {
      if (t.trim()) el.dataset.tip = t;
      el.removeAttribute('title');
    }
    if (!el.dataset.tip) return;
    target = el;
    timer = window.setTimeout(show, 380);
  });
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}
