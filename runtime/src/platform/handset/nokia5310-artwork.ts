import caseSvg from './5310-case.svg?raw';

export const handsetFace = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(caseSvg);

let artwork: Document | undefined;
const printedLegends = new Map<string, string>();

function artworkElement(id: string): Element {
  artwork ??= new DOMParser().parseFromString(caseSvg, 'image/svg+xml');
  return artwork.getElementById(id)!;
}

export function handsetKeypadLightMarkup(id: string): string {
  const prefix = id.replace(/[^\w-]/g, '_');
  const definitions = artworkElement('keypad-light').parentElement!.innerHTML;
  // Each handset owns its SVG definitions, including their internal references.
  const scoped = definitions.replace(/(id="|href="#|url\(#)([\w-]+)/g,
    (_match, attribute: string, name: string) => attribute + prefix + '-' + name);
  return `<defs>${scoped}</defs><use href="#${prefix}-keypad-light"/>`;
}

export function handsetKeyLegendMarkup(id: string): string {
  const existing = printedLegends.get(id);
  if (existing) return existing;
  // The printed symbols contain paths and groups of their own, with no references.
  const markup = artworkElement('print-' + id).outerHTML.replace(/ id="[^"]+"/, '');
  printedLegends.set(id, markup);
  return markup;
}
