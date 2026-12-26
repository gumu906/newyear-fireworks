import './styles.css';
import './flight.css';
import { ShowApp } from './app/ShowApp';

function boot(): void {
  const bootScreen = document.getElementById('boot-screen');
  const message = bootScreen?.querySelector<HTMLElement>('[data-boot-msg]');
  try {
    const app = new ShowApp();
    window.addEventListener('pagehide', () => app.dispose(), { once: true });
  } catch (err) {
    console.error('[newyear] 启动失败', err);
    if (bootScreen) {
      bootScreen.classList.remove('is-hidden', 'is-done');
      bootScreen.classList.add('is-error');
    }
    if (message) {
      const reason = err instanceof Error ? err.message : String(err);
      message.textContent = `启动失败：${reason}。请确认浏览器已启用 WebGL2 / 硬件加速后刷新重试。`;
    }
    const w = window as unknown as { __newyearReady?: boolean; __newyearError?: string };
    w.__newyearReady = false;
    w.__newyearError = err instanceof Error ? err.message : String(err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
