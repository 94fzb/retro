import { MAX_EDGE, MAX_PIXELS, encodeCanvasPng } from '../player/capture';
// Vite's worker URL builds a standalone classic script. The host fetches it on
// demand for the opaque document. Neither side starts a Worker.
import rendererUrl from './domRenderer.ts?worker&url';

export async function captureGame(game: MessagePort | null, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!game) throw new Error('请先启动游戏');
  // Only this click creates a reply port. Never accept a URL, filename, or
  // pre-encoded file from an untrusted game, even over the private channel.
  const {port1,port2} = new MessageChannel();
  const request = new AbortController();
  const cancel = () => request.abort();
  const timer = setTimeout(cancel, 12000);
  signal.addEventListener('abort',cancel);
  try {
    const pixels = await new Promise<ImageData>((resolve,reject) => {
      let requested = false;
      const fail = () => {
        // Also release a bridge waiting for an unavailable renderer.
        if (requested) port1.postMessage(null);
        reject(new Error('无法读取游戏画面，请重试或使用系统截图'));
      };
      request.signal.onabort = fail;
      port1.onmessageerror = fail;
      port1.onmessage = async ({data}) => {
        if (data === 'renderer' && !requested) {
          requested = true;
          try {
            const response = await fetch(rendererUrl, {mode:'same-origin',redirect:'error',signal:request.signal});
            if (!response.ok) return fail();
            port1.postMessage(await response.text());
          } catch { fail(); }
          return;
        }
        if (!(data instanceof ImageData) || !data.width || !data.height ||
            data.width > MAX_EDGE || data.height > MAX_EDGE || data.width * data.height > MAX_PIXELS ||
            !(data.data instanceof Uint8ClampedArray)) return fail();
        resolve(data);
      };
      game.postMessage({type:'capture', maxEdge:MAX_EDGE, maxPixels:MAX_PIXELS}, [port2]);
    });
    const canvas = document.createElement('canvas');
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法创建截图画布');
    context.putImageData(pixels,0,0);
    const screenshot = await encodeCanvasPng(canvas);
    signal.throwIfAborted();
    return screenshot;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',cancel);
    request.signal.onabort = null;
    request.abort();
    port1.close();
  }
}
