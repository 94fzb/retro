/** Optional, framework-independent HTML sandbox and package entry. */
export {checkHtmlPackageSize,htmlExtension,inspectHtml,unpackHtml,type HtmlGame} from './platform/html/package';
export {htmlViewport,openHtmlGame,type HtmlGameOptions,type HtmlPlayer} from './platform/html/player';
export {deleteHtmlSave,exportHtmlSave,htmlBackup,loadHtmlSave,readHtmlBackup,storageLimit,
  storeHtmlSave,validateHtmlSave,withSaveLock,type HtmlSave} from './platform/html/saves';
export {sandboxDocument} from './platform/html/bridge';
export {captureGame} from './platform/html/capture';
