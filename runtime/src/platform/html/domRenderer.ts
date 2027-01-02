// Isolated entry for html2canvas 1.4.1. Its ordinary document clone opens a
// second opaque origin whose document is unreadable here. Keep its computed
// styles, pseudo-elements and canvas copies, but lay them out in a shadow tree.
import { CacheStorage } from 'html2canvas/dist/lib/core/cache-storage';
import { Context } from 'html2canvas/dist/lib/core/context';
import { Bounds } from 'html2canvas/dist/lib/css/layout/bounds';
import { isTransparent, parseColor } from 'html2canvas/dist/lib/css/types/color';
import { DocumentCloner } from 'html2canvas/dist/lib/dom/document-cloner';
import { parseTree } from 'html2canvas/dist/lib/dom/node-parser';
import { CanvasRenderer } from 'html2canvas/dist/lib/render/canvas/canvas-renderer';

CacheStorage.setContext(window);

async function render(scale:number) {
  const width = innerWidth, height = innerHeight;
  const context = new Context({logging:false, allowTaint:false, useCORS:false, imageTimeout:2000},
    new Bounds(0,0,width,height));
  const scrolls: [Element,number,number][] = [];
  class GameCloner extends DocumentCloner {
    override createElementClone<T extends HTMLElement | SVGElement>(node:T) {
      const copy = super.createElementClone(node);
      // Clones share a window with the game. Do not replay inline image load
      // handlers, media playback or autofocus when inspecting their layout.
      for (const attr of copy.getAttributeNames()) {
        if (/^(on|autoplay$|autofocus$)/i.test(attr)) copy.removeAttribute(attr);
      }
      if (node !== document.scrollingElement && (node.scrollLeft || node.scrollTop)) {
        scrolls.push([copy,node.scrollLeft,node.scrollTop]);
      }
      return copy;
    }
  }
  const clone = new GameCloner(context,document.documentElement,{
    copyStyles:true, inlineImages:false, allowTaint:false,
    ignoreElements:node => /^(iframe|object|embed|link|meta|base|style|script|audio)$/i.test(node.localName),
  }).clonedReferenceElement!;
  const host = document.createElement('div');
  host.inert = true;
  host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;inset:0!important;' +
    'opacity:0!important;pointer-events:none!important;overflow:hidden!important;z-index:-2147483648!important';
  host.attachShadow({mode:'closed'}).append(clone);
  let root;
  try {
    document.documentElement.append(host);
    host.scrollTo({left:scrollX,top:scrollY,behavior:'instant'});
    for (const [node,x,y] of scrolls) node.scrollTo({left:x,top:y,behavior:'instant'});
    root = parseTree(context,clone);
  } finally { host.remove(); }

  // HTML propagates the body's background across an otherwise transparent viewport.
  let backgroundColor = root.styles.backgroundColor;
  if (isTransparent(backgroundColor)) backgroundColor = parseColor(context,getComputedStyle(document.body).backgroundColor);
  if (isTransparent(backgroundColor)) backgroundColor = 0xffffffff;
  if (backgroundColor === root.styles.backgroundColor) root.styles.backgroundColor = 0;
  return new CanvasRenderer(context,{backgroundColor,scale,x:0,y:0,width,height}).render(root);
}

// The bridge keeps the function after immediately removing this script.
(document.currentScript as HTMLScriptElement & {render:typeof render}).render = render;
