/**
 * arena.js — Adaptador para Arena.ai (https://arena.ai).
 *
 * Modos de la web (independientes entre sí; este adaptador cubre el flujo común de forma genérica):
 *   · Direct       → /{categoria}/direct?model_a=...   (prioritario)
 *   · Battle       → /, /auto, /text, /code, /image, /search, /video
 *   · Side by side → /{categoria}/side-by-side?model_a=...&model_b=...
 *   · Agent Mode   → /agent
 *   · Conversación → /c/{id}
 *
 * Aspectos comprobados contra fuentes reales (2026-12-19):
 *   · Cuadro de conversación: `div[role="textbox"][contenteditable="true"].tiptap.ProseMirror`
 *     (Observado en el DOM de arena.ai; `WMB.dom.setText` ya escribe en ProseMirror vía execCommand).
 *   · Botón de enviar/detener: `button[data-perf-target="send"]` con `aria-label` traducido
 *     (send / stop) y `aria-disabled`; al generar, el svg interior es un `<rect>` (stop) en vez
 *     de una flecha. Visto en el bundle JS actual de arena.ai; por eso no se depende del texto.
 *   · Lista de mensajes: `main ol` (clases `flex-col-reverse` / `mt-8`); cada mensaje es un `<li>`
 *     con un bloque `.prose`. El mensaje del usuario va alineado a la derecha (`justify-end` /
 *     `self-end`), el del asistente no. (Contrastado con la extensión arena-export, que funciona
 *     sobre el DOM real de arena.ai.)
 *   · El orden visual se resuelve con `getBoundingClientRect().top`, así que da igual que la lista
 *     sea `flex-col-reverse` (DOM invertido) o normal.
 *
 * Compatibilidad multimodelo: este archivo NO conoce ni menciona modelos, proveedores ni versiones.
 * El motor MCP (prompt_builder.js, mcp_parser.js, core_bridge.js) es genérico: cualquier modelo que
 * respete el protocolo `mcp_call` funciona. Este adaptador solo lee/escribe en el DOM.
 */
(() => {
  'use strict';
  const WMB = globalThis.WMB;
  if (!WMB) return;

  /** Rutas por modo (patrones observados en arena.ai; la query `mode` se comprueba en getMode()). */
  const MODE_PATTERNS = {
    agent: /^\/(?:[^/]+\/)?agent(?:\/|$)/,
    sideBySide: /^\/(?:[^/]+\/)?side-by-side(?:\/|$)/,
    direct: /^\/(?:[^/]+\/)?direct(?:\/|$)/,
    chat: /^\/(?:c|chat)\//,
  };

  const GROW_MS = 2000;                                   // el último mensaje creció hace menos de esto → generando
  const STOP_RE = /stop|detener|parar|det[eé]n|cancel|abort|arr[eê]ter|中止|停止|останов/i;
  const USER_CLASS_RE = /\bjustify-end\b/;

  const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const textOf = (el) => norm(el?.innerText ?? el?.textContent ?? '');
  const hashOf = (el) => WMB.hash(textOf(el));

  /** Posición visual: `top` menor = más arriba = más antiguo. */
  function visualPos(el) {
    try {
      const rect = el.getBoundingClientRect();
      return { top: rect.top, left: rect.left, area: rect.width * rect.height };
    } catch { return { top: 0, left: 0, area: 0 }; }
  }

  /** true si `el` es el cuadro de texto (tiptap/ProseMirror o textarea), no un mensaje. */
  function isComposerLike(el) {
    return Boolean(el?.closest?.('form, [contenteditable="true"], .ProseMirror, textarea'));
  }

  class ArenaAdapter extends WMB.BaseAdapter {
    #grow = { path: '', len: 0, at: 0 };
    #lastBanner = '';

    constructor() {
      super({
        id: 'arena',
        name: 'Arena.ai',
        selectors: {
          composer: [
            'div[role="textbox"][contenteditable="true"].ProseMirror',
            'div.ProseMirror[contenteditable="true"]',
            'div[role="textbox"][contenteditable="true"]',
            'textarea[name="message"]',
            'form textarea',
            'textarea[placeholder*="Ask" i]',
            'textarea[placeholder*="Pregunta" i]',
            'textarea[placeholder*="Preguntar" i]',
            'textarea',
          ],
          sendButton: [
            'button[data-perf-target="send"]',
            'button[aria-label="Send message"]',
            'button[aria-label*="Send" i]',
            'button[aria-label*="Enviar" i]',
            'button[type="submit"]',
          ],
          // La lista se resuelve en getAssistantMessages(): aquí quedan los contenedores candidatos.
          assistantMessages: ['main ol > li', 'main li', 'main .prose'],
          // En Arena el botón de enviar y el de detener son el MISMO; se distingue en isStreaming().
          stopButton: [],
          fileInput: ['input[type="file"]'],
        },
      });
    }

    matches(hostname) {
      const host = String(hostname || '').toLowerCase();
      return host === 'arena.ai' || host.endsWith('.arena.ai');
    }

    /** Modo activo según la ruta y la query (`mode`, `model_b`). Solo informativo: el flujo es el mismo. */
    getMode() {
      const path = location.pathname || '/';
      const params = new URLSearchParams(location.search || '');
      const mode = `${params.get('mode') || ''} ${params.get('chat-modality') || ''}`.toLowerCase();
      if (MODE_PATTERNS.agent.test(path) || mode.includes('agent')) return 'agent';
      if (MODE_PATTERNS.sideBySide.test(path) || mode.includes('side-by-side') || mode.includes('side_by_side') || params.has('model_b')) return 'side-by-side';
      if (MODE_PATTERNS.direct.test(path) || mode.includes('direct')) return 'direct';
      if (MODE_PATTERNS.chat.test(path)) return 'chat';
      return 'battle';
    }

    /** Texto visible del selector de modelo (solo para el registro; nunca se codifica un modelo concreto). */
    getModelLabel() {
      const picker = document.querySelector('[data-perf-target="model_picker"]');
      return norm(picker?.textContent ?? '').slice(0, 60);
    }

    // ───────────── Mensajes ─────────────

    /** Lista canónica de mensajes (varias formas según versión de la web). */
    #messageList() {
      return document.querySelector('main ol.flex-col-reverse')
        || document.querySelector('main ol')
        || document.querySelector('ol.flex-col-reverse')
        || document.querySelector('ol.mt-8.flex')
        || document.querySelector('ol.mt-8')
        || null;
    }

    /** Clasifica un nodo de mensaje: 'user' | 'assistant' | null (no es un mensaje). */
    #classify(el) {
      if (!el || !(el instanceof HTMLElement)) return null;
      if (isComposerLike(el)) return null;
      const explicit = el.getAttribute('data-message-author-role') || el.getAttribute('data-role') || el.getAttribute('data-author');
      if (explicit) return /user|human/i.test(explicit) ? 'user' : 'assistant';
      const cls = String(el.className || '');
      if (USER_CLASS_RE.test(cls) || /\buser\b/i.test(cls)) return 'user';
      // El contenido del mensaje (o sus primeros ancestros dentro del nodo) alineado al final ⇒ usuario.
      const payload = el.querySelector('.prose') || el;
      let node = payload;
      for (let depth = 0; node && node !== el && depth < 5; depth += 1, node = node.parentElement) {
        const c = String(node.className || '');
        if (/\bjustify-end\b/.test(c) || /\bself-end\b/.test(c)) return 'user';
      }
      try { if (payload !== el && payload.closest('.justify-end, .self-end')) return 'user'; } catch { /* noop */ }
      return 'assistant';
    }

    /** Elementos de mensaje (únicos, sin anidados) en orden cronológico (último = más reciente). */
    getAssistantMessages() {
      const roots = [];
      const seen = new Set();
      const add = (el) => {
        if (!el || !(el instanceof HTMLElement) || seen.has(el) || isComposerLike(el)) return;
        seen.add(el);
        roots.push(el);
      };

      const list = this.#messageList();
      if (list) {
        for (const child of Array.from(list.children)) add(child);
      }
      if (!roots.length) {
        for (const li of Array.from(document.querySelectorAll('main li'))) add(li);
      }
      if (!roots.length) {
        // Sin lista: cada bloque .prose de main que no sea el cuadro de texto.
        for (const prose of Array.from(document.querySelectorAll('main .prose'))) {
          if (isComposerLike(prose)) continue;
          add(prose.parentElement && !isComposerLike(prose.parentElement) ? prose.parentElement : prose);
        }
      }

      // Sin contenedores anidados (si un candidato contiene a otro, sobra el interior).
      const only = roots.filter((el) => !roots.some((other) => other !== el && el.contains(other)));
      const messages = only
        .filter((el) => (el.querySelector('.prose') || el.classList.contains('prose') || textOf(el)) && textOf(el))
        .filter((el) => this.#classify(el) === 'assistant');

      // Orden visual (arriba → abajo). Desempate estable por orden de documento.
      return messages.sort((a, b) => {
        const pa = visualPos(a);
        const pb = visualPos(b);
        if (Math.abs(pa.top - pb.top) > 4) return pa.top - pb.top;
        if (Math.abs(pa.left - pb.left) > 4) return pa.left - pb.left;
        // Si no hay layout (rects a 0), manda el orden del documento.
        return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
      });
    }

    /**
     * Clave estable por CONTENIDO (hash + nº de mensajes anteriores idénticos + ruta), de modo que
     * un repintado de la página no «renueva» una llamada ya ejecutada.
     */
    getMessageKey(element, index) {
      const attr = element.getAttribute?.('data-message-id') || element.getAttribute?.('data-turn-id') || element.id;
      if (attr) return `arena:${location.pathname}:${attr}`;
      const hash = hashOf(element);
      let before = 0;
      for (const other of this.getAssistantMessages()) {
        if (other === element) break;
        if (hashOf(other) === hash) before += 1;
      }
      return `arena:${location.pathname}:${hash}|${before}`;
    }

    // ───────────── Generación en curso ─────────────

    /** Botón de enviar/detener de Arena (mismo nodo cambia de función). */
    #actionButton() {
      const preferred = Array.from(document.querySelectorAll('button[data-perf-target="send"]'));
      const list = preferred.length ? preferred : Array.from(document.querySelectorAll(this.selectors.sendButton.join(',')));
      const visible = list.filter((b) => (b.offsetWidth || b.offsetHeight || b.getClientRects?.().length));
      return visible[0] || list[0] || null;
    }

    /** true si el botón es «detener» (generando), false si es «enviar». */
    #isStopButton(button) {
      if (!button) return false;
      const label = `${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''}`;
      if (STOP_RE.test(label)) return true;
      // En el bundle actual: generar = icono cuadrado (<rect>), enviar = flecha (<path>).
      try { if (button.querySelector('svg rect')) return true; } catch { /* noop */ }
      return false;
    }

    isStreaming() {
      const button = this.#actionButton();
      if (button && this.#isStopButton(button) && (button.offsetWidth || button.offsetHeight || button.getClientRects?.().length)) return true;
      const pending = document.querySelector('[data-testid="pending-chat"]');
      if (pending && (pending.offsetWidth || pending.offsetHeight || pending.getClientRects?.().length)) return true;

      // Red de seguridad: el último mensaje del asistente sigue creciendo.
      const messages = this.getAssistantMessages();
      const last = messages[messages.length - 1] ?? null;
      const len = last ? textOf(last).length : 0;
      const now = Date.now();
      const old = this.#grow;
      if (old.path !== location.pathname) this.#grow = { path: location.pathname, len, at: 0 };
      else {
        if (len > old.len) old.at = now;
        old.len = len;
      }
      return now - this.#grow.at < GROW_MS;
    }

    // ───────────── Envío ─────────────

    /**
     * Botón de ENVIAR visible (null mientras el mismo botón es «detener»: así el motor nunca pulsa «stop»
     * por error al entregar un resultado).
     */
    getSendButton() {
      const button = this.#actionButton();
      if (!button || this.#isStopButton(button)) return null;
      return button;
    }

    /**
     * Pulsa «enviar» si el botón está en modo envío; si no (o si tarda), Enter en el cuadro.
     * Solo da por enviado cuando el texto SALIÓ del cuadro.
     */
    async submit(timeout = 4000) {
      const composer = this.getComposer();
      if (!composer) return false;
      const hasText = () => WMB.dom.getText(composer).trim().length > 0;
      if (!hasText()) return true;

      if (this.isStreaming()) {
        const idle = await WMB.waitFor(() => !this.isStreaming(), { timeout, interval: 200 });
        if (!idle) return false;
      }
      const gone = () => !hasText();

      const button = await WMB.waitFor(() => {
        const b = this.#actionButton();
        return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !this.#isStopButton(b) ? b : null;
      }, { timeout: 1200, interval: 100 });
      if (button) {
        button.click();
        if (await WMB.waitFor(gone, { timeout: 2500, interval: 150 })) return true;
      }

      composer.focus();
      const init = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      composer.dispatchEvent(new KeyboardEvent('keydown', init));
      composer.dispatchEvent(new KeyboardEvent('keypress', init));
      composer.dispatchEvent(new KeyboardEvent('keyup', init));
      if (await WMB.waitFor(gone, { timeout: 2500, interval: 150 })) return true;
      return !hasText();
    }

    // ───────────── Observación ─────────────

    observeResponses(callback, options) {
      // Deja constancia del modo y del modelo elegido en la web (registro de compatibilidad), sin tocar nada.
      const banner = () => {
        const line = `Arena.ai · modo ${this.getMode()}${this.getModelLabel() ? ` · ${this.getModelLabel()}` : ''}`;
        if (line !== this.#lastBanner) {
          this.#lastBanner = line;
          this.debug?.('ok', line);
        }
      };
      banner();
      const stop = super.observeResponses(callback, options);
      // Un latido ligero para registrar cambios de modo/modelo (Direct ↔ Battle, cambio de modelo…).
      const timer = setInterval(() => { if (WMB.extensionAlive()) banner(); }, 5000);
      return () => { clearInterval(timer); stop?.(); };
    }
  }

  WMB.registerAdapter(new ArenaAdapter());
})();
