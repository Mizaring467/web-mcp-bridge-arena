// Pruebas del adaptador de Arena.ai con un DOM simulado (sin navegador ni dependencias).
// Cubre: registro/modos, extracción de mensajes por orden visual, claves estables anti-duplicado,
// botón enviar/detener (mismo nodo), envío de resultados y anti-eco.
import assert from 'node:assert/strict';

// ───────── DOM mínimo (solo lo que usa el adaptador) ─────────
const splitTop = (str, isSep) => {
  const out = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (const ch of String(str)) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    if (depth === 0 && isSep(ch)) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
};

const ATTR_RE = /^([\w:-]+)(?:\s*([*^$~|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))(?:\s+([iIsS]))?)?$/;
const compiled = new Map();

function compileSimple(sel) {
  if (compiled.has(sel)) return compiled.get(sel);
  const tokens = [];
  let i = 0;
  const tag = /^([a-zA-Z][\w-]*|\*)/.exec(sel);
  if (tag) { if (tag[1] !== '*') tokens.push({ t: 'tag', v: tag[1].toUpperCase() }); i = tag[0].length; }
  while (i < sel.length) {
    const ch = sel[i];
    if (ch === '.') {
      const m = /^\.([\w-]+)/.exec(sel.slice(i));
      if (!m) throw new Error(`selector no soportado: ${sel}`);
      tokens.push({ t: 'class', v: m[1] }); i += m[0].length;
    } else if (ch === '#') {
      const m = /^#([\w-]+)/.exec(sel.slice(i));
      if (!m) throw new Error(`selector no soportado: ${sel}`);
      tokens.push({ t: 'id', v: m[1] }); i += m[0].length;
    } else if (ch === '[') {
      let j = i + 1;
      let quote = '';
      for (; j < sel.length; j += 1) {
        const c = sel[j];
        if (quote) { if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === ']') break;
      }
      if (j >= sel.length) throw new Error(`selector no soportado: ${sel}`);
      const expr = sel.slice(i + 1, j).trim();
      const a = ATTR_RE.exec(expr);
      if (!a) throw new Error(`atributo no soportado: ${expr}`);
      tokens.push({ t: 'attr', name: a[1], op: a[2] || '', value: a[3] ?? a[4] ?? a[5] ?? '', ci: /i/i.test(a[6] || '') });
      i = j + 1;
    } else {
      throw new Error(`selector no soportado: ${sel}`);
    }
  }
  const fn = (el) => tokens.every((tok) => {
    if (tok.t === 'tag') return el.tagName === tok.v;
    if (tok.t === 'class') return String(el.className || '').split(/\s+/).includes(tok.v);
    if (tok.t === 'id') return el.id === tok.v;
    const raw = el.getAttribute(tok.name);
    if (tok.op === '') return raw !== null;
    if (raw === null) return false;
    const a = tok.ci ? String(raw).toLowerCase() : String(raw);
    const b = tok.ci ? String(tok.value).toLowerCase() : String(tok.value);
    if (tok.op === '=') return a === b;
    if (tok.op === '*=') return a.includes(b);
    if (tok.op === '^=') return a.startsWith(b);
    if (tok.op === '$=') return a.endsWith(b);
    if (tok.op === '~=') return a.split(/\s+/).includes(b);
    return false;
  });
  compiled.set(sel, fn);
  return fn;
}

const matchSimple = (el, sel) => compileSimple(sel)(el);
function matchComplex(el, sel) {
  const parts = splitTop(sel, (ch) => /\s/.test(ch));
  if (!parts.length) return false;
  if (!matchSimple(el, parts[parts.length - 1])) return false;
  let need = parts.length - 2;
  let node = el.parentElement;
  while (need >= 0 && node) {
    if (matchSimple(node, parts[need])) need -= 1;
    node = node.parentElement;
  }
  return need < 0;
}
const selectorsOf = (sel) => splitTop(sel, (ch) => ch === ',');

let rootEl = null;
const orderOf = (node) => {
  const nodes = [];
  const walk = (n) => { nodes.push(n); for (const c of n.children) walk(c); };
  if (rootEl) walk(rootEl);
  return nodes.indexOf(node);
};

class El {
  constructor(tag, opts = {}) {
    this.tagName = String(tag).toUpperCase();
    this.className = opts.class || '';
    this.id = opts.id || '';
    this._attrs = { ...(opts.attrs || {}) };
    this.children = [];
    this.parentElement = null;
    this._text = opts.text || '';
    this.offsetWidth = opts.width === 0 || opts.visible === false ? 0 : (opts.width ?? 100);
    this.offsetHeight = opts.height === 0 || opts.visible === false ? 0 : (opts.height ?? 20);
    this._rect = opts.rect || null;
    this.disabled = Boolean(opts.disabled);
    this.style = {};
    this.onClick = opts.onClick || null;
    this.onKeyDown = opts.onKeyDown || null;
    this.focused = false;
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get innerText() { return this.textContent; }
  get classList() {
    const self = this;
    const list = () => String(self.className || '').split(/\s+/).filter(Boolean);
    return {
      contains: (c) => list().includes(c),
      add: (...cs) => { self.className = [...new Set([...list(), ...cs])].join(' '); },
      remove: (...cs) => { self.className = list().filter((c) => !cs.includes(c)).join(' '); },
    };
  }
  getAttribute(name) {
    if (name === 'class') return this.className || null;
    if (name === 'id') return this.id || null;
    return name in this._attrs ? String(this._attrs[name]) : null;
  }
  setAttribute(name, value) {
    if (name === 'class') this.className = String(value);
    else if (name === 'id') this.id = String(value);
    else this._attrs[name] = String(value);
  }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  focus() { this.focused = true; }
  click() { this.onClick?.(this); }
  dispatchEvent(ev) {
    if (ev?.type === 'keydown' && ev.key === 'Enter') this.onKeyDown?.(ev);
    if (ev?.type === 'click') this.onClick?.(this);
    return true;
  }
  closest(sel) {
    const list = selectorsOf(sel);
    for (let n = this; n; n = n.parentElement) if (list.some((s) => matchComplex(n, s))) return n;
    return null;
  }
  matches(sel) { return selectorsOf(sel).some((s) => matchComplex(this, s)); }
  querySelectorAll(sel) {
    const list = selectorsOf(sel);
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (list.some((s) => matchComplex(c, s))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  contains(node) { for (let n = node; n; n = n.parentElement) if (n === this) return true; return false; }
  compareDocumentPosition(other) {
    const a = orderOf(this);
    const b = orderOf(other);
    if (b > a) return 4; // DOCUMENT_POSITION_FOLLOWING
    if (b < a) return 2;
    return 0;
  }
  getBoundingClientRect() {
    if (this._rect) return { left: 0, width: 100, height: 20, ...this._rect };
    const i = Math.max(0, orderOf(this));
    return { top: i * 10, left: 0, width: 100, height: 20 };
  }
  getClientRects() { return this.offsetWidth || this.offsetHeight ? [{ width: this.offsetWidth, height: this.offsetHeight }] : []; }
}

const loc = { pathname: '/', search: '', href: 'https://arena.ai/' };
const setPath = (pathname, search = '') => { loc.pathname = pathname; loc.search = search; loc.href = `https://arena.ai${pathname}${search}`; };

globalThis.HTMLElement = El;
globalThis.Node = { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 };
globalThis.location = loc;
globalThis.KeyboardEvent = class { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } };
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.sessionStorage = { getItem: () => null, setItem() {} };
globalThis.document = {
  get body() { return rootEl; },
  hidden: false,
  querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
  querySelector: (sel) => rootEl.querySelector(sel),
  addEventListener() {},
  removeEventListener() {},
};

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 3)));
globalThis.WMB = {
  sleep,
  waitFor: async (fn, { timeout = 4000, interval = 100 } = {}) => {
    const end = Date.now() + Math.min(timeout, 300);
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(Math.min(interval, 8));
    }
    return fn() || null;
  },
  hash: (s) => {
    let h = 2166136261 >>> 0;
    for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(36);
  },
  firstVisible: (selectors) => {
    for (const sel of selectors) {
      const el = document.querySelectorAll(sel).find((x) => x.offsetWidth || x.offsetHeight);
      if (el) return el;
    }
    return null;
  },
  allMatches: (selectors) => selectors.flatMap((sel) => document.querySelectorAll(sel)),
  exists: (selectors) => selectors.some((sel) => document.querySelector(sel)),
  t: (key) => key,
  extensionAlive: () => true,
  extractMcpCalls: () => [],
  looksMalformed: () => false,
  dom: {
    getText: (el) => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : (el.innerText || el.textContent || '')),
    setText: async (el, text, { append = true } = {}) => {
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        el.value = append && el.value ? `${el.value}\n\n${text}` : text;
        return true;
      }
      const prev = el.textContent || '';
      el.textContent = append && prev ? `${prev}\n\n${text}` : text;
      return true;
    },
    purgeStale: async () => false,
  },
};

await import('../content_scripts/adapters/base_adapter.js');
await import('../content_scripts/adapters/arena.js');
const adapter = WMB.findAdapter('arena.ai');
assert.ok(adapter, 'ArenaAdapter debe registrarse y encontrar arena.ai');
assert.equal(WMB.findAdapter('chatgpt.com'), null);

// ───────── Constructores de página ─────────
function build({ messages = [], streaming = false, showSend = true, sendClears = true, enterClears = true, pending = false, pendingVisible = true } = {}) {
  rootEl = new El('body');
  const main = new El('main');
  const ol = new El('ol', { class: 'flex-col-reverse' });
  main.append(ol);
  rootEl.append(main);
  const counts = { clicks: 0, keys: 0 };
  for (const m of messages) {
    const li = new El('li', {
      class: m.role === 'user' ? 'justify-end' : (m.class || ''),
      attrs: m.attrs || {},
      rect: m.top !== undefined ? { top: m.top, left: 0, width: 320, height: 40 } : null,
    });
    const prose = new El('div', { class: 'prose', text: m.text });
    li.append(prose);
    ol.append(li);
  }
  const form = new El('form');
  const composer = new El('div', {
    class: 'tiptap ProseMirror prose',
    attrs: { role: 'textbox', contenteditable: 'true', 'aria-label': 'Ask anything…' },
    width: 600, height: 90,
  });
  composer.onKeyDown = (ev) => { if (ev.key === 'Enter' && enterClears) { counts.keys += 1; composer.textContent = ''; } };
  form.append(composer);
  let sendBtn = null;
  if (showSend) {
    sendBtn = new El('button', {
      attrs: { 'data-perf-target': 'send', type: 'button', 'aria-label': streaming ? 'Stop generating' : 'Send message' },
      width: 40, height: 40,
    });
    const svg = new El('svg');
    svg.append(new El(streaming ? 'rect' : 'path'));
    sendBtn.append(svg);
    sendBtn.onClick = () => { counts.clicks += 1; if (sendClears) composer.textContent = ''; };
    form.append(sendBtn);
  }
  rootEl.append(form);
  if (pending) rootEl.append(new El('div', { attrs: { 'data-testid': 'pending-chat' }, width: pendingVisible ? 100 : 0, height: pendingVisible ? 20 : 0 }));
  return { main, ol, composer, sendBtn, counts, form };
}

// 1) Registro, host y detección de modo por ruta/query
assert.equal(adapter.matches('arena.ai'), true);
assert.equal(adapter.matches('sub.arena.ai'), true);
assert.equal(adapter.matches('arena.ai.evil.example'), false);
setPath('/'); assert.equal(adapter.getMode(), 'battle');
setPath('/direct'); assert.equal(adapter.getMode(), 'direct');
setPath('/text/direct'); assert.equal(adapter.getMode(), 'direct');
setPath('/text/battle', '?mode=side-by-side&model_a=x&model_b=y'); assert.equal(adapter.getMode(), 'side-by-side');
setPath('/c/019c'); assert.equal(adapter.getMode(), 'chat');
setPath('/agent'); assert.equal(adapter.getMode(), 'agent');
setPath('/', '?mode=direct'); assert.equal(adapter.getMode(), 'direct');
setPath('/blog'); assert.equal(adapter.getMode(), 'battle', 'cualquier otra ruta cae en el flujo común');

// 2) Mensajes: orden visual, usuario excluido, atributos explícitos y selector de modelo
setPath('/c/uno');
build({
  messages: [
    { role: 'assistant', text: 'segunda respuesta', top: 300 },
    { role: 'user', text: 'pregunta del usuario', top: 200 },
    { role: 'assistant', text: 'primera respuesta', top: 100 },
  ],
});
let msgs = adapter.getAssistantMessages();
assert.equal(msgs.length, 2);
assert.deepEqual(msgs.map((m) => m.textContent), ['primera respuesta', 'segunda respuesta'], 'debe ordenar por posición visual y excluir al usuario');

build({
  messages: [
    { role: 'user', text: 'u', top: 10, attrs: { 'data-message-author-role': 'user' } },
    { role: 'assistant', text: 'a', top: 20, attrs: { 'data-message-author-role': 'assistant' } },
    { role: 'user', text: 'self-end', top: 30, class: 'self-end' },
  ],
});
assert.deepEqual(adapter.getAssistantMessages().map((m) => m.textContent), ['a'], 'data-message-author-role y self-end deben clasificarse bien');

// Selector de modelo: solo se lee su texto, sin depender de un modelo concreto
const picker = new El('button', { attrs: { 'data-perf-target': 'model_picker' }, text: '  Modelo de prueba  ' });
rootEl.append(picker);
assert.equal(adapter.getModelLabel(), 'Modelo de prueba');

// 2b) Fallback de mensajes: una lista presente pero vacía no debe bloquear el escaneo de bloques MCP fuera de ella.
setPath('/c/fallback');
rootEl = new El('body');
const fallbackMain = new El('main');
const nonMessageList = new El('ol');
nonMessageList.append(new El('li'));
const assistantArticle = new El('article', { rect: { top: 120, left: 0, width: 400, height: 60 } });
const fallbackPre = new El('pre');
const arenaCallText = '{"mcp_call":{"server":"desktop_commander_remote","name":"list_devices","arguments":{}}}';
const fallbackCode = new El('code', { text: arenaCallText });
fallbackPre.append(fallbackCode);
assistantArticle.append(fallbackPre);
fallbackMain.append(nonMessageList, assistantArticle);
rootEl.append(fallbackMain);
msgs = adapter.getAssistantMessages();
assert.equal(msgs.length, 1, 'una lista no válida debe activar el fallback al bloque MCP');
assert.equal(adapter.getMessageText(msgs[0]), arenaCallText, 'el texto visible del bloque MCP debe conservarse');
const multilineCallText = `{
  "mcp_call": {
    "server": "desktop_commander_remote",
    "name": "list_devices",
    "arguments": {}
  }
}`;
const multilineCode = new El('code', { text: multilineCallText });
assert.equal(adapter.getMessageText(multilineCode), multilineCallText, 'el lector del mensaje no debe normalizar saltos de línea JSON');

// El fallback no debe rescatar código MCP que pertenezca a un mensaje del usuario.
rootEl = new El('body');
const userMain = new El('main');
const userArticle = new El('article', { attrs: { 'data-message-author-role': 'user' } });
const userPre = new El('pre');
userPre.append(new El('code', { text: arenaCallText }));
userArticle.append(userPre);
userMain.append(userArticle);
rootEl.append(userMain);
assert.equal(adapter.getAssistantMessages().length, 0, 'un bloque MCP dentro del mensaje del usuario nunca se clasifica como respuesta');

// 2c) DOM actual de Arena: `ol[data-perf-target="transcript"]` con `justify-end` en la COLUMNA.
// Regresión: antes ese `justify-end` se heredaba a todas las filas y todo se clasificaba como usuario (0 mensajes).
setPath('/c/01a2908b-a68f-799c-97a0-981890192af1');
rootEl = new El('body');
const tMain = new El('main');
const transcript = new El('ol', {
  class: 'mt-8 flex w-full max-w-screen-xl grow flex-col-reverse justify-end gap-4 overscroll-none duration-500',
  attrs: { 'data-perf-target': 'transcript' },
});
transcript.append(new El('div', { class: 'h-0' }));
transcript.append(new El('li', { class: 'w-full max-w-screen-xl', text: 'Comparative feedback banner' }));
const tUser = new El('div', { class: 'flex justify-end', attrs: { 'data-evaluation-user-message': 'u-1' } });
tUser.append(new El('div', { class: 'prose', text: 'pregunta del usuario' }));
const tReply = '{"mcp_call":{"server":"desktop_commander_remote","name":"list_devices","arguments":{}}}';
const tAssistant = new El('div', { class: 'mx-auto max-w-[800px] w-full' });
tAssistant.append(new El('div', { class: 'prose', text: tReply }));
transcript.append(tUser, tAssistant);
tMain.append(transcript);
rootEl.append(tMain);
msgs = adapter.getAssistantMessages();
assert.equal(msgs.length, 1, 'la columna justify-end no debe convertir en usuario al asistente');
assert.equal(msgs[0], tAssistant);
assert.equal(adapter.getMessageText(msgs[0]), tReply);
const tKey = adapter.getMessageKey(msgs[0], 0);
build({ messages: [{ role: 'assistant', text: tReply, top: 100 }] });
assert.equal(adapter.getMessageKey(adapter.getAssistantMessages()[0], 0), `arena:/c/01a2908b-a68f-799c-97a0-981890192af1:${tKey.split(':').pop()}`, 'la clave del mensaje visible no debe depender de la estructura');
// Sin atributo en la fila del usuario, la clase justify-end de la propia fila sí lo identifica.
transcript.removeChild?.(tUser);
tUser._attrs = {};
tUser.className = 'flex justify-end';
msgs = adapter.getAssistantMessages();
assert.equal(msgs.length, 1, 'solo la fila del usuario (no la columna) debe excluirse por justify-end');

// 3) Claves estables por contenido (anti-duplicado y repintados)
setPath('/c/claves');
build({ messages: [{ role: 'assistant', text: 'llamada: {"mcp_call":{"server":"s","name":"t"}}', top: 100 }] });
const key1 = adapter.getMessageKey(adapter.getAssistantMessages()[0], 0);
build({ messages: [{ role: 'assistant', text: 'llamada: {"mcp_call":{"server":"s","name":"t"}}', top: 555 }] });
const key2 = adapter.getMessageKey(adapter.getAssistantMessages()[0], 0);
assert.equal(key1, key2, 'mismo contenido en la misma ruta ⇒ misma clave aunque se repinte');
build({ messages: [{ role: 'assistant', text: 'igual', top: 100 }, { role: 'assistant', text: 'igual', top: 200 }] });
const keys = adapter.getAssistantMessages().map((m, i) => adapter.getMessageKey(m, i));
assert.notEqual(keys[0], keys[1], 'dos mensajes idénticos deben tener claves distintas');
setPath('/c/otra');
assert.notEqual(adapter.getMessageKey(adapter.getAssistantMessages()[0], 0), keys[0], 'otra ruta ⇒ otra clave');
build({ messages: [{ role: 'assistant', text: 'x', top: 100, attrs: { 'data-message-id': 'msg-1' } }] });
assert.match(adapter.getMessageKey(adapter.getAssistantMessages()[0], 0), /^arena:.*msg-1$/);

// 4) Botón enviar/detener: mismo nodo; nunca devolver «stop» como botón de envío
setPath('/c/estado');
build({ messages: [{ role: 'assistant', text: 'hola', top: 100 }] });
assert.equal(adapter.isStreaming(), false);
assert.ok(adapter.getSendButton(), 'en reposo debe devolver el botón de envión');
assert.equal((await adapter.submit()), true, 'sin texto no hay nada que enviar');
let page = build({ messages: [{ role: 'assistant', text: 'hola', top: 100 }] });
page.composer.textContent = 'mensaje del usuario';
assert.equal(await adapter.submit(), true);
assert.equal(page.counts.clicks, 1);
assert.equal(page.composer.textContent, '');

build({ messages: [{ role: 'assistant', text: 'hola', top: 100 }], streaming: true });
assert.equal(adapter.isStreaming(), true, 'svg <rect> + aria-label Stop ⇒ generando');
assert.equal(adapter.getSendButton(), null, 'mientras genera no debe exponer el botón como «enviar»');
build({ messages: [{ role: 'assistant', text: 'hola', top: 100 }], pending: true, showSend: false });
assert.equal(adapter.isStreaming(), true, 'pending-chat visible ⇒ generando');
build({ messages: [{ role: 'assistant', text: 'hola', top: 100 }], pending: true, pendingVisible: false, showSend: false });
assert.equal(adapter.isStreaming(), false, 'pending-chat oculto no debe contar');
build({ messages: [{ role: 'assistant', text: 'hola', top: 100 }], showSend: false });
const grow = adapter.getAssistantMessages()[0];
adapter.isStreaming();
grow._text = 'hola, creciendo durante la respuesta';
assert.equal(adapter.isStreaming(), true, 'red de seguridad: el último mensaje creció');

// 5) sendToolResult: un solo clic, respeto a modo manual y Enter como alternativa
setPath('/c/envio');
const TEXT = '[MCP_RESULT server="demo" tool="x" status="ok"]\nsalida\n[/MCP_RESULT]';
page = build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 100 }] });
let res = await adapter.sendToolResult(TEXT);
assert.equal(res.ok, true);
assert.equal(page.counts.clicks, 1);
assert.equal(page.counts.keys, 0);
assert.equal(page.composer.textContent, '');

page = build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 100 }], showSend: false });
res = await adapter.sendToolResult(TEXT);
assert.equal(res.ok, true, 'sin botón visible debe enviar con Enter');
assert.equal(page.counts.keys, 1);

page = build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 100 }] });
res = await adapter.sendToolResult(TEXT, { autoSend: false });
assert.equal(res.ok, true);
assert.equal(page.counts.clicks, 0);
assert.equal(page.composer.textContent, TEXT);

// Con «detener» activo no se pulsa el botón para detener por error
page = build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 100 }], streaming: true });
res = await adapter.sendToolResult(TEXT);
assert.equal(res.ok, false, 'si sigue generando no puede enviar el resultado');
assert.equal(page.counts.clicks, 0, 'nunca debe pulsar el botón de detener');

// 6) Anti-eco: un repintado no es respuesta nueva; contenido o mensaje nuevo sí
setPath('/c/eco');
page = build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 100 }] });
assert.equal((await adapter.sendToolResult(TEXT)).ok, true);
build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 420 }] });
assert.equal(adapter.hasReacted(), false, 'mismo contenido repintado no es una reacción');
build({ messages: [{ role: 'assistant', text: 'CALL_A con más texto', top: 100 }] });
assert.equal(adapter.hasReacted(), true, 'contenido cambiado sí es respuesta');
page = build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 100 }] });
assert.equal((await adapter.sendToolResult(TEXT)).ok, true);
build({ messages: [{ role: 'assistant', text: 'CALL_A', top: 100 }, { role: 'assistant', text: 'CALL_A', top: 200 }] });
assert.equal(adapter.hasReacted(), true, 'mensaje nuevo (aunque repita texto) sí es respuesta');

console.log('✔ Arena.ai: modos, mensajes, claves, botón único, envío y anti-eco OK');
