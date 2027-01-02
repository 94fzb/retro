import { readArchive } from '../../core/handset/archive';

const filePath = (name: string) => name.split(/[?#]/, 1)[0];
export const htmlExtension = (name: string) => /\.(?:html?|zip)$/i.test(filePath(name));

/** Reserve room for decoding and sending the package into the opaque frame. */
export function checkHtmlPackageSize(bytes: number) {
  const memory = (globalThis.navigator as Navigator & {deviceMemory?: number})?.deviceMemory || 4;
  if (bytes > Math.max(32, memory * 16) * 1024 * 1024) throw new Error('HTML 包过大，可能耗尽本机内存，请精简资源后重试。');
}

export interface HtmlGame {
  entry: string;
  html: string;
  files: Map<string, Blob>;
  /** 0 means device-width, undefined means the default 480 × 640 canvas. */
  viewport?: number;
}

const types: Record<string, string> = {
  js:'text/javascript', mjs:'text/javascript', css:'text/css', json:'application/json',
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', svg:'image/svg+xml',
  webp:'image/webp', avif:'image/avif', ico:'image/x-icon', bmp:'image/bmp',
  mp3:'audio/mpeg', wav:'audio/wav', ogg:'audio/ogg', m4a:'audio/mp4', aac:'audio/aac',
  mp4:'video/mp4', webm:'video/webm', woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf', otf:'font/otf',
};
function cleanPath(value: string) {
  const path = value.replaceAll('\\', '/');
  if (/^(?:\/|[a-z]:)|[\x00-\x1f]/i.test(path) || path.split('/').includes('..')) throw new Error('ZIP 条目路径无效');
  return path.split('/').filter(part => part && part !== '.').join('/');
}

export async function unpackHtml(bytes: Uint8Array, filename: string): Promise<HtmlGame> {
  checkHtmlPackageSize(bytes.byteLength);
  const files = new Map<string, Blob>();
  let entry = '';
  let source = bytes;
  if (/\.zip$/i.test(filePath(filename)) || (bytes[0] === 80 && bytes[1] === 75)) {
    // Reuse the engine's streaming size checks, duplicate detection and CRC validation.
    const archive = await readArchive(bytes, {packed: bytes.length, part: 64*1024*1024, count: 10240},
      false, path => { cleanPath(path); return true; }).catch(error => {
      throw new Error('无法读取 HTML 游戏 ZIP：' + String(error.message).replaceAll('JAR', 'ZIP'));
    });
    for (const [name, data] of archive) {
      const path = cleanPath(name);
      if (!path || /[\\/]$/.test(name)) continue;
      if (files.has(path)) throw new Error('ZIP 包含重复路径');
      const extension = path.split('.').pop()!.toLowerCase();
      files.set(path, new Blob([data], {type: types[extension] || 'application/octet-stream'}));
      if (/(^|\/)index\.html$/i.test(path) && (!entry || path.split('/').length < entry.split('/').length)) {
        entry = path;
        source = data;
      }
    }
    if (!entry) throw new Error('ZIP 中找不到 index.html 入口。');
    files.delete(entry);
  }
  checkHtmlPackageSize(source.byteLength);
  let html = '';
  try { html = new TextDecoder('utf-8', {fatal:true}).decode(source); } catch { /* report below */ }
  if (html.includes('\0') || !/<(?:html(?=[\s/>])|!doctype\s+html(?=[\s>]))/i.test(html)) throw new Error('请选择有效的 UTF-8 HTML 游戏文件。');
  // Don't ask a DOM parser to materialize a multi-million-element document.
  // A large inline audio/image payload does not affect this guard.
  let tags = 0;
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<',i+1)) {
    if (++tags > 250000) throw new Error('HTML 文档过于复杂，无法安全加载。');
  }
  return {html, entry: entry || 'index.html', files};
}

function dataIcon(value: string | null) {
  // Keep SVG icons on opaque data: URLs, even when opened outside the <img>.
  if (value && value.length <= 512 * 1024 &&
      /^data:image\/(?:png|gif|jpeg|webp|svg\+xml|x-icon|vnd.microsoft.icon)(?:;[^,]*)?,/i.test(value)) return value;
}

export async function inspectHtml(bytes: Uint8Array, filename: string, customIcon?: string) {
  const game = await unpackHtml(bytes, filename);
  // Template contents are inert, including images, frames and custom elements.
  const template = document.createElement('template');
  const end = game.html.search(/<\/head\s*>|<body\b/i);
  template.innerHTML = end < 0 ? game.html : game.html.slice(0,end);
  const dom = template.content;
  const name = dom.querySelector('title')?.textContent?.trim().slice(0,200) || '';
  const viewport = dom.querySelector('meta[name="viewport" i]')?.getAttribute('content');
  if (viewport != null) {
    const width = Number(/\bwidth\s*=\s*(\d+)/i.exec(viewport)?.[1]);
    game.viewport = width > 0 && width <= 4096 ? width : 0;
  }
  let iconUrl = dataIcon(customIcon ?? null);
  if (customIcon && !iconUrl) {
    try {
      const url = new URL(customIcon, document.baseURI);
      if (url.origin === location.origin && /^https?:$/.test(url.protocol) && !url.username && !url.password) iconUrl = url.href;
    } catch { /* Use the embedded icon. */ }
  }
  const embedded = dataIcon(dom.querySelector('link[rel~="icon" i]')?.getAttribute('href') ?? null);
  return {game, name, icon:undefined, iconUrl:iconUrl || embedded, version:'', vendor:''};
}
