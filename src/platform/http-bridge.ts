export type HttpBridgeOption = string | {url: string; protocol: 'zrlog-json'} | null;

/** Resolve on the page before passing the descriptor to a Worker. */
export function resolveHttpBridge(bridge: HttpBridgeOption): HttpBridgeOption {
  if (!bridge) return null;
  const url = new URL(typeof bridge === 'string' ? bridge : bridge.url, document.baseURI);
  if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('网络转发接口必须与页面同源');
  return typeof bridge === 'string' ? url.href : { ...bridge, url: url.href };
}
