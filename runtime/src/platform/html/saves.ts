import { deleteSave, loadSave, saveData } from '../storage';
import { downloadBlob } from '../player/download';

export type HtmlSave = {localStorage: Record<string, string>; sessionStorage: Record<string, string>};
export const storageLimit = 5 * 1024 * 1024;
const key = (id: string) => id + ':storage'; // id is html:<package SHA-256>, never provided by the game.

function strings(value: unknown) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('HTML 存档内容无效');
  let size = 0;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'string') throw new Error('HTML 存档内容无效');
    size += k.length + v.length + 1;
    if (size > storageLimit) throw new Error('HTML 游戏存档过大');
  }
  return value as Record<string, string>;
}

export function validateHtmlSave(value: HtmlSave): HtmlSave {
  return {localStorage: strings(value?.localStorage), sessionStorage: strings(value?.sessionStorage)};
}

export async function loadHtmlSave(id: string) {
  const data = await loadSave<Partial<HtmlSave>>(key(id));
  return validateHtmlSave({localStorage: {}, sessionStorage: {}, ...data});
}

export function readHtmlBackup(sha256: string, json: string) {
  const data = JSON.parse(json);
  if (data?.format !== 'retro-html-storage' || data.version !== 1) throw new Error('不支持的 HTML 游戏存档格式');
  if (data.sha256 !== sha256) throw new Error('存档不属于当前 HTML 游戏版本');
  return validateHtmlSave({localStorage:data.localStorage, sessionStorage:data.sessionStorage ?? {}});
}

export function htmlBackup(sha256: string, name: string, save: HtmlSave) {
  const data = {format:'retro-html-storage', version:1, sha256, name, localStorage:strings(save.localStorage)};
  return new Blob([JSON.stringify(data)], {type:'application/json'});
}

export function exportHtmlSave(sha256: string, name: string, save: HtmlSave) {
  downloadBlob(htmlBackup(sha256, name, save), name + '.html-save.json');
}

// Serialize uninstalls with writes from other open article/toolbox tabs.
export async function withSaveLock(id: string, operation: () => Promise<void>): Promise<void> {
  if (navigator.locks) await navigator.locks.request(key(id), operation);
  else await operation();
}
export function storeHtmlSave(id: string, data: HtmlSave) {
  return saveData(key(id), validateHtmlSave(data));
}

export function deleteHtmlSave(id: string) {
  return deleteSave(key(id));
}
