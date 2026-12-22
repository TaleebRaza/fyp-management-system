import type { PointerEvent as ReactPointerEvent } from 'react';

export function startAgendaDrag(event: ReactPointerEvent<HTMLElement>, drop: (target: HTMLElement) => void) {
  if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest('button,select,textarea,input')) return;
  const source = event.currentTarget;
  const pointer = event.pointerId;
  const viewport = source.closest('main') ?? document.documentElement;
  const top = viewport.getBoundingClientRect().top;
  const bottom = top + viewport.clientHeight;
  const selector = source.dataset.slot ? '[data-slot], [data-next]' : '[data-next]';
  let ghost: HTMLElement | undefined;
  let target: HTMLElement | null = null;
  let frame = 0;
  let x = event.clientX;
  let y = event.clientY;

  function paint() {
    frame = 0;
    if (!ghost || !source.isConnected) return clear();
    ghost.style.transform = `translate(${x + 10}px,${y + 10}px)`;
    const underPointer = document.elementFromPoint(x, y);
    const next = underPointer?.closest<HTMLElement>(selector) ?? null;
    if (next !== target) {
      target?.removeAttribute('data-over');
      target = next;
      if (next && next !== source) next.dataset.over = 'true';
    }
    const lane = underPointer?.closest<HTMLElement>('[data-lane]');
    const bounds = lane?.getBoundingClientRect();
    const dx = bounds && (x < bounds.left + 32 ? -12 : x > bounds.right - 32 ? 12 : 0);
    const dy = y < top + 60 ? -14 : y > bottom - 60 ? 14 : 0;
    const left = lane?.scrollLeft;
    const scrollTop = viewport.scrollTop;
    if (dx) lane?.scrollBy(dx, 0);
    if (dy) viewport.scrollBy(0, dy);
    if (lane?.scrollLeft !== left || viewport.scrollTop !== scrollTop) frame = requestAnimationFrame(paint);
  }

  function move(e: PointerEvent) {
    if (e.pointerId !== pointer) return;
    if (!ghost) {
      if (Math.hypot(e.clientX - x, e.clientY - y) < 5) return;
      ghost = document.createElement('div');
      ghost.className = 'pointer-events-none fixed left-0 top-0 z-50 max-w-56 rounded-xl bg-[var(--color-primary)] px-3 py-2 text-sm text-white shadow-lg';
      ghost.textContent = source.dataset.title || '';
      document.body.append(ghost);
    }
    x = e.clientX;
    y = e.clientY;
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function clear() {
    cancelAnimationFrame(frame);
    ghost?.remove();
    target?.removeAttribute('data-over');
    source.removeEventListener('pointermove', move);
    source.removeEventListener('pointerup', end);
    source.removeEventListener('lostpointercapture', clear);
    document.removeEventListener('keydown', escape);
    window.removeEventListener('blur', clear);
    if (source.hasPointerCapture(pointer)) source.releasePointerCapture(pointer);
  }
  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape') clear();
  }
  function end(e: PointerEvent) {
    if (e.pointerId !== pointer) return;
    clear();
    const destination = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(selector);
    if (ghost && destination && destination !== source) drop(destination);
  }
  source.setPointerCapture(pointer);
  source.addEventListener('pointermove', move);
  source.addEventListener('pointerup', end);
  source.addEventListener('lostpointercapture', clear);
  document.addEventListener('keydown', escape);
  window.addEventListener('blur', clear);
}
