import { icon } from './icons';

/** Right-hand glass drawer that hosts one tool panel at a time. */
export class PanelHost {
  readonly root: HTMLElement;
  readonly body: HTMLDivElement;
  readonly title: HTMLHeadingElement;
  current: string | null = null;

  constructor(root: HTMLElement, private readonly onClose: () => void) {
    this.root = root;
    this.title = root.querySelector('#panel-title') as HTMLHeadingElement;
    this.body = root.querySelector('#panel-body') as HTMLDivElement;
    const closeBtn = root.querySelector('#panel-close') as HTMLButtonElement;
    closeBtn.innerHTML = icon('close', 18);
    closeBtn.addEventListener('click', () => this.onClose());
  }

  open(id: string, title: string, content: HTMLElement): void {
    this.current = id;
    this.title.textContent = title;
    this.body.replaceChildren(content);
    this.body.scrollTop = 0;
    this.root.classList.add('is-open');
    this.root.setAttribute('aria-hidden', 'false');
  }

  close(): void {
    this.current = null;
    this.root.classList.remove('is-open');
    this.root.setAttribute('aria-hidden', 'true');
  }
}
