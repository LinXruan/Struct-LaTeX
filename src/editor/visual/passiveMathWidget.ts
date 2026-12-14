import { EditorView, WidgetType } from "@codemirror/view";
import {
  ensureMathJax,
  flushFinishRenderMath,
  isMathJaxLoaded,
  renderTexToElement,
} from "../mathJaxCache";

/**
 * Passive non-interactive rendered math widget placed when the cursor touches the
 * outer boundary (`blockFrom` / `blockTo`) of a formula, preventing Obsidian Live Preview
 * from flashing raw LaTeX source across the 1-char boundary gap.
 */
export class PassiveMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly isBlockWidget: boolean
  ) {
    super();
  }

  eq(other: PassiveMathWidget): boolean {
    return (
      this.tex === other.tex &&
      this.display === other.display &&
      this.isBlockWidget === other.isBlockWidget
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const el = doc.createElement(this.isBlockWidget ? "div" : "span");
    el.className = this.isBlockWidget
      ? "sl-passive-math sl-passive-block"
      : "sl-passive-math sl-passive-inline";

    const render = (): void => {
      el.replaceChildren();
      const res = renderTexToElement(el, this.tex, this.display);
      if (res.ok && !res.cached) {
        void flushFinishRenderMath();
      }
    };

    if (isMathJaxLoaded()) {
      render();
    } else {
      void ensureMathJax().then(() => {
        if (el.isConnected) render();
      });
    }

    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}
