import type { HtmlGame } from './package';
import type { HtmlSave } from './saves';

const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; media-src data: blob:; font-src data: blob:; connect-src 'none'; worker-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
const policy = '<meta http-equiv="Content-Security-Policy" content="' + csp + '"><meta name="referrer" content="no-referrer">';

// These functions are serialized into srcdoc. Keep them free of module references.
// Blob URLs must be created by the opaque origin that will consume them.
async function resolveArchive(game: HtmlGame) {
  const {entry, files} = game;
  if (!files.size) return game.html;
  const urls = new Map<string,string>();
  const css = new Map<string,string>();
  for (const [path, file] of files) {
    if (file.type === 'text/css') css.set(path, await file.text());
    else urls.set(path, URL.createObjectURL(file));
  }
  const encode = (path: string) => path.split('/').map(encodeURIComponent).join('/');
  function lookup(value: string, from: string) {
    if (!value || /^(?:#|\/\/|[a-z][\w+.-]*:)/i.test(value.trim())) return;
    try {
      const url = new URL(value, 'https://package.invalid/' + encode(from));
      if (url.origin !== 'https://package.invalid') return;
      const path = decodeURIComponent(url.pathname.slice(1));
      if (files.has(path)) return {path, hash:url.hash};
    } catch { /* Malformed paths stay subject to the same offline CSP. */ }
  }
  function rewrite(value: string, from = entry): string {
    const file = lookup(value, from);
    if (!file) return value;
    const {path, hash} = file;
    if (!urls.has(path) && css.has(path)) {
      const text = css.get(path)!;
      css.delete(path); // break cyclic @imports
      urls.set(path, URL.createObjectURL(new Blob([style(text, path)], {type:'text/css'})));
    }
    const url = urls.get(path);
    return url ? url + hash : value;
  }
  function style(text: string, from: string) {
    return text.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]+))\s*\)/gi,
      (_, a,b,c) => 'url(' + JSON.stringify(rewrite((a ?? b ?? c).trim(), from)) + ')')
      .replace(/@import\s+(["'])([^"']+)\1/gi, (_, _quote, path) => '@import ' + JSON.stringify(rewrite(path, from)));
  }
  const dom = new DOMParser().parseFromString(game.html, 'text/html');
  for (const el of dom.querySelectorAll('[src],link[href],image[href],use[href],[poster],[style],[srcset]')) {
    for (const attr of ['src','href','poster','style','srcset']) {
      const source = el.getAttribute(attr);
      if (!source) continue;
      const target = attr === 'style' ? style(source,entry) : attr === 'srcset'
        ? source.replace(/(^|,\s*)([^,\s]+)/g, (_,sep,path) => sep + rewrite(path)) : rewrite(source);
      el.setAttribute(attr, target);
    }
  }
  for (const el of dom.querySelectorAll('style')) el.textContent = style(el.textContent || '', entry);

  // Games also construct sprites and sounds in JavaScript.
  for (const proto of [HTMLImageElement.prototype, HTMLMediaElement.prototype, HTMLSourceElement.prototype, HTMLScriptElement.prototype]) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'src');
    if (descriptor?.set) Object.defineProperty(proto, 'src', {...descriptor, set(value) {descriptor.set!.call(this, rewrite(String(value)));}});
  }
  const set = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    set.call(this, name, /^(src|poster)$/i.test(name) ? rewrite(String(value)) : value);
  };
  window.Audio = new Proxy(Audio, {construct(target, args) {
    return Reflect.construct(target, args.length ? [rewrite(String(args[0]))] : []);
  }});
  const fetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const file = typeof input === 'string' && lookup(input, entry);
    if (file && (!init?.method || init.method === 'GET')) return Promise.resolve(new Response(files.get(file.path)));
    return fetch(input, init);
  };
  return dom.documentElement.outerHTML;
}

// The renderer runs in the game's document so its pixels, CSS and blob URLs
// stay in their original security context. Cache it only for this launch.
function createCapture() {
  type Renderer = (scale:number) => Promise<HTMLCanvasElement>;
  let render:Renderer | undefined;

  function singleCanvas() {
    const canvas = document.querySelector('canvas');
    if (!canvas?.width || !canvas.height || canvas.parentElement !== document.body) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.x || rect.y || rect.width !== innerWidth || rect.height !== innerHeight) return;
    // Be conservative. Even a full-size canvas may have a DOM scoreboard.
    for (const node of document.body.childNodes) {
      if (node === canvas || node.nodeType === Node.COMMENT_NODE) continue;
      if (node instanceof Element ? getComputedStyle(node).display !== 'none' : node.textContent?.trim()) return;
    }
    const layers = [document.documentElement, document.body, canvas];
    const styles = layers.map(el => getComputedStyle(el));
    for (const [index,style] of styles.entries()) {
      if (style.visibility !== 'visible' || style.opacity !== '1' || style.filter !== 'none' ||
          style.transform !== 'none' || style.backgroundImage !== 'none' || style.clipPath !== 'none' ||
          style.borderRadius !== '0px' || style.objectFit !== 'fill' ||
          ['::before','::after'].some(p => getComputedStyle(layers[index],p).content !== 'none')) return;
    }
    if (canvas.clientWidth !== innerWidth || canvas.clientHeight !== innerHeight || styles[2].padding !== '0px') return;
    return {canvas,styles};
  }

  function install(source:string) {
    const script = document.createElement('script') as HTMLScriptElement & {render?:Renderer};
    script.textContent = source;
    try {
      document.head.appendChild(script);
      render = script.render;
    } finally { script.remove(); }
  }

  return async function capture(reply:MessagePort, maxEdge:number, maxPixels:number) {
    try {
      const native = singleCanvas();
      const width = native?.canvas.width ?? innerWidth, height = native?.canvas.height ?? innerHeight;
      const scale = Math.min(1,maxEdge/width,maxEdge/height,Math.sqrt(maxPixels/(width*height)));
      let image:HTMLCanvasElement;
      if (native) {
        image = document.createElement('canvas');
        image.width = Math.max(1, Math.floor(width*scale));
        image.height = Math.max(1, Math.floor(height*scale));
        const ctx = image.getContext('2d')!;
        for (const color of ['white',...native.styles.map(style => style.backgroundColor)]) {
          ctx.fillStyle = color;
          ctx.fillRect(0,0,image.width,image.height);
        }
        ctx.drawImage(native.canvas,0,0,image.width,image.height);
      } else {
        if (!render) {
          const source = await new Promise<string | null>(resolve => {
            reply.onmessage = event => resolve(event.data);
            reply.postMessage('renderer');
          });
          if (!source) return;
          install(source);
        }
        image = await render!(scale);
      }
      const pixels = image.getContext('2d')!.getImageData(0,0,image.width,image.height);
      reply.postMessage(pixels,[pixels.data.buffer]);
    } catch {
      reply.postMessage(null);
    } finally { reply.close(); }
  };
}

function gameBridge(resolveFiles: typeof resolveArchive, policy: string, capture: ReturnType<typeof createCapture>) {
  type Init = {game:HtmlGame; save:HtmlSave; limit:number};
  window.addEventListener('message', async (event:MessageEvent<Init>) => {
    if (event.source !== parent.parent || !event.ports[0]) return;
    const channel = event.ports[0];
    const {game,save,limit} = event.data;
    try {
      const html = await resolveFiles(game);
      // Reset the bootstrap document before registering listeners. The inherited
      // policy remains active, including while the parser processes the first tag.
      document.open();
      let dirty = false;
      const local = new Map(Object.entries(save.localStorage));
      const session = new Map(Object.entries(save.sessionStorage));
      function sync() {
        if (dirty) return;
        dirty = true;
        queueMicrotask(() => {
          dirty = false;
          channel.postMessage({type:'save', save:{localStorage:Object.fromEntries(local),sessionStorage:Object.fromEntries(session)}});
        });
      }
      function storage(values: Map<string,string>) {
        let size = 0;
        for (const [k,v] of values) size += k.length + v.length + 1;
        const api = {
          get length() { return values.size; },
          key(index:number) { return Array.from(values.keys())[Number(index) >>> 0] ?? null; },
          getItem(key:string) { return values.get(String(key)) ?? null; },
          setItem(key:string, value:string) {
            key = String(key); value = String(value);
            const previous = values.get(key);
            if (previous === value) return;
            const next = size + value.length + (previous == null ? key.length + 1 : -previous.length);
            if (next > limit) throw new DOMException('Storage full', 'QuotaExceededError');
            size = next; values.set(key,value); sync();
          },
          removeItem(key:string) {
            key = String(key);
            const old = values.get(key);
            if (old == null) return;
            size -= key.length + old.length + 1;
            values.delete(key); sync();
          },
          clear() { if (values.size) { values.clear(); size = 0; sync(); } },
        };
        return new Proxy(api, {
          get(target,k) { return typeof k === 'string' && !Object.hasOwn(target,k) && values.has(k) ? values.get(k) : Reflect.get(target,k); },
          set(_target,k,v) { api.setItem(String(k), v); return true; },
          deleteProperty(_target,k) { api.removeItem(String(k)); return true; },
          has(target,k) { return values.has(String(k)) || Reflect.has(target,k); },
          ownKeys() { return Array.from(values.keys()); },
          getOwnPropertyDescriptor(_target,k) {
            if (values.has(String(k))) return {configurable:true, enumerable:true, writable:true, value:values.get(String(k))};
          },
        });
      }
      Object.defineProperties(window, {localStorage:{value:storage(local)}, sessionStorage:{value:storage(session)}});
      const keys: Record<string,number> = {ArrowLeft:37, ArrowUp:38, ArrowRight:39, ArrowDown:40, Enter:13, Escape:27, ' ':32};
      function dispatch(key:string, down:boolean) {
        const digit = /^[0-9]$/.test(key);
        const code = digit ? 'Digit' + key : key === ' ' ? 'Space' : key;
        const keyCode = digit ? key.charCodeAt(0) : keys[key] || 0;
        const event = new KeyboardEvent(down ? 'keydown' : 'keyup', {key,code,bubbles:true,cancelable:true,composed:true});
        Object.defineProperties(event, {keyCode:{value:keyCode}, which:{value:keyCode}});
        (document.activeElement || document).dispatchEvent(event);
      }
      // Suspend common game loops without reloading the sandbox or replaying
      // missed interval ticks. Leave wall-clock time under the game's control.
      let paused = false;
      const deferred = new Map<number,() => void>();
      const frames = new Map<number,FrameRequestCallback>();
      const raf = window.requestAnimationFrame.bind(window);
      const cancel = window.cancelAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => {
        const id = raf(time => { if (paused) frames.set(id,callback); else callback(time); });
        return id;
      };
      window.cancelAnimationFrame = id => { frames.delete(id); cancel(id); };
      const timers:Window=window;
      for (const method of ['setInterval','setTimeout'] as const) {
        timers[method] = new Proxy(timers[method], {apply(target,self,args) {
          const [fn,delay,...rest] = args;
          if (typeof fn !== 'function') return Reflect.apply(target,self,args);
          const run = () => fn.apply(window,rest);
          const id:number = Reflect.apply(target,self,[() => {
            if (!paused) run();
            else if (method === 'setTimeout') deferred.set(id,run);
          },delay]);
          return id;
        }});
      }
      const clear = window.clearTimeout.bind(window);
      window.clearTimeout = window.clearInterval = id => { deferred.delete(Number(id)); clear(id); };
      const media = new Set<HTMLMediaElement>();
      const animations = new Set<Animation>();
      function pause(value:boolean) {
        if (paused === value) return;
        paused = value;
        if (paused) {
          for (const el of document.querySelectorAll<HTMLMediaElement>('audio,video')) {
            if (!el.paused) { media.add(el); el.pause(); }
          }
          for (const item of document.getAnimations()) {
            if (item.playState === 'running') { animations.add(item); item.pause(); }
          }
        } else {
          for (const el of media) void el.play().catch(()=>{});
          for (const item of animations) item.play();
          for (const callback of frames.values()) raf(callback);
          for (const callback of deferred.values()) setTimeout(callback,0);
          media.clear(); animations.clear(); frames.clear(); deferred.clear();
        }
      }
      channel.onmessage = ({data,ports}) => {
        if (data.type === 'capture' && ports[0]) void capture(ports[0],data.maxEdge,data.maxPixels);
        if (data.type === 'key' && !paused) dispatch(data.key, data.down);
        if (data.type === 'pause') pause(data.paused);
      };
      for (const kind of ['keydown','keyup'] as const) {
        window.addEventListener(kind, e => {
          if (e.key !== 'F1' && e.key !== 'F2') return;
          e.preventDefault(); e.stopImmediatePropagation();
          if (e.key === 'F1' && kind === 'keydown' && !e.repeat) channel.postMessage({type:'menu'});
          if (e.key === 'F2') dispatch('Escape', kind === 'keydown');
        }, true);
      }
      document.addEventListener('click', e => {
        const a = e.target instanceof Element && e.target.closest('a[href],area[href]');
        if (a && !a.getAttribute('href')?.startsWith('#')) e.preventDefault();
      }, true);
      window.addEventListener('DOMContentLoaded', () => channel.postMessage({type:'ready'}), {once:true});
      document.write('<!doctype html>' + policy + '<style>html,body{overscroll-behavior:none}</style>' + html);
      document.close();
    } catch (e) {
      channel.postMessage({type:'error', message:String(e),stack:e instanceof Error?e.stack:undefined});
    }
  }, {once:true});
}

// An iframe's own CSP cannot forbid window.location navigating that same frame.
// Its *parent's* frame-src directive can. Both levels are opaque, scripts-only
// srcdoc documents. Only the inner frame receives a private, per-launch port.
export function sandboxDocument(archive: boolean) {
  const header = archive ? policy : policy.replaceAll("'unsafe-inline' blob:", "'unsafe-inline'");
  const inner = '<!doctype html>' + header + '<script>(' + gameBridge.toString() + ')('
    + resolveArchive.toString() + ',' + JSON.stringify(header) + ',(' + createCapture.toString() + ')())</script>';
  const escaped = inner.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
  return '<!doctype html>' + header + '<style>*{margin:0;border:0;overscroll-behavior:none}iframe{touch-action:none;display:block;width:100vw;height:100vh}</style>'
    + '<iframe title="HTML 游戏" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="' + escaped + '"></iframe>';
}
