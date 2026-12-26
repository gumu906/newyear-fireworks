export type ToastKind = 'info' | 'success' | 'error';

let toastRoot: HTMLElement | null = null;

export function initToasts(root: HTMLElement): void {
  toastRoot = root;
}

export function toast(message: string, kind: ToastKind = 'info', duration = 2800): void {
  if (!toastRoot) return;
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.textContent = message;
  toastRoot.appendChild(el);
  while (toastRoot.children.length > 4) toastRoot.firstElementChild?.remove();
  requestAnimationFrame(() => el.classList.add('is-visible'));
  window.setTimeout(() => {
    el.classList.remove('is-visible');
    window.setTimeout(() => el.remove(), 320);
  }, duration);
}
