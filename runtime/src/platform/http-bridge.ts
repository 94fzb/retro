export type HttpBridgeOption = string | {url: string; protocol: 'zrlog-json'} | null;
/** A status is an upstream response, even for a 403. A rejected bridge
 * request has no upstream status. Never include guest URLs or credentials. */
export type HttpResult={status:number;bytes:number}|{error:'blocked'|'unreachable'|'failed'};

/** Resolve on the page before passing the descriptor to a Worker. */
export function resolveHttpBridge(bridge: HttpBridgeOption): HttpBridgeOption {
  if (!bridge) return null;
  const url = new URL(typeof bridge === 'string' ? bridge : bridge.url, document.baseURI);
  if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('网络转发接口必须与页面同源');
  return typeof bridge === 'string' ? url.href : { ...bridge, url: url.href };
}
