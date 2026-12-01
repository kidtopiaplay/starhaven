// Two tiny helpers every screen uses to build plain HTML buttons and boxes.

/** Creates an element with an optional class, text and click handler. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', content = '', onClick?: () => void): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content) element.textContent = content;
  if (onClick) element.addEventListener('click', onClick);
  return element;
}

/** A button that shows whether it is the chosen one (a tab, a setting, a colour). */
export function choiceButton(caption: string, chosen: boolean, onClick: () => void, className = ''): HTMLButtonElement {
  const button = make('button', className, caption, onClick);
  button.setAttribute('aria-pressed', String(chosen));
  return button;
}

/** A CSS colour from a 0xRRGGBB number. */
export const cssColor = (color: number): string => `#${color.toString(16).padStart(6, '0')}`;
