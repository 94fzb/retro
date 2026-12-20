import { SaxesParser } from 'saxes';
import type { VM } from './vm.js';
const P = 'javax/xml/parsers/SAXParser',
  F = P + 'Factory',
  H = 'org/xml/sax/helpers/DefaultHandler',
  A = 'org/xml/sax/Attributes',
  S = 'Ljava/lang/String;',
  E = 'org/xml/sax/SAXException';
export function installSax(vm: VM) {
  const C = vm.nativeClass.bind(vm),
    N = vm.native.bind(vm);
  for (const name of [P, F, H, A]) C(name);
  C(E, 'java/lang/Exception');
  C('org/xml/sax/SAXParseException', E);
  C('javax/xml/parsers/ParserConfigurationException', 'java/lang/Exception');
  N(F, 'newInstance', '()L' + F + ';', () => vm.object(F), true);
  for (const [prop, get] of [
    ['Validating', 'isValidating'],
    ['NamespaceAware', 'isNamespaceAware'],
  ]) {
    N(F, 'set' + prop, '(Z)V', (s, [v]) => {
      s[prop] = v;
    });
    for (const t of [P, F]) N(t, get, '()Z', (s) => s[prop] || 0);
  }
  N(F, 'newSAXParser', '()L' + P + ';', (s) => {
    if (s.Validating) vm.raise('javax/xml/parsers/ParserConfigurationException', 'DTD validation is unavailable');
    return { ...vm.object(P), NamespaceAware: s.NamespaceAware };
  });
  N(A, 'getLength', '()I', (s) => s.items.length);
  for (const field of ['Value', 'QName', 'LocalName', 'URI', 'Type'])
    N(A, 'get' + field, '(I)' + S, (s, [i]) => s.items[i]?.[field] ?? null);
  N(
    A,
    'getValue',
    '(' + S + ')' + S,
    (s, [name]) => s.items.find((a: any) => a.QName === (name?.value ?? name))?.Value ?? null
  );
  N(
    A,
    'getValue',
    '(' + S + S + ')' + S,
    (s, [uri, name]) =>
      s.items.find((a: any) => a.URI === (uri?.value ?? uri) && a.LocalName === (name?.value ?? name))?.Value ??
      null
  );
  const callbacks: Record<string, string> = {
    startDocument: '()V',
    endDocument: '()V',
    startElement: '(' + S.repeat(3) + 'L' + A + ';)V',
    endElement: '(' + S.repeat(3) + ')V',
    characters: '([CII)V',
  };
  N(H, '<init>', '()V', () => {});
  for (const [name, desc] of Object.entries(callbacks)) N(H, name, desc, () => {});
  N(P, 'parse', '(Ljava/io/InputStream;L' + H + ';)V', function* (s, [input, handler]): Generator<any, void, any> {
    vm.nonnull(handler);
    const bytes: Uint8Array = yield* vm.readStreamBytes(input);
    const call = (name: string, ...args: any[]) => ({ self: handler, name, desc: callbacks[name], args });
    const ns = !!s.NamespaceAware;
    const parser = new SaxesParser({ xmlns: ns });
    const events: ReturnType<typeof call>[] = [];
    const names = (tag: any) => [tag.uri || '', ns ? tag.local : '', tag.name];
    const text = (value: string) => {
      if (!value.length) return;
      const chars = vm.array('C', value.length);
      for (let i = 0; i < value.length; i++) chars.data[i] = value.charCodeAt(i);
      events.push(call('characters', chars, 0, value.length));
    };
    parser.on('doctype', () => {
      throw Error('DOCTYPE disabled');
    });
    parser.on('text', text);
    parser.on('cdata', text);
    parser.on('opentag', (tag) => {
      const attrs = vm.object(A);
      attrs.items = Object.entries(tag.attributes).map(([key, item]: [string, any]) => ({
        QName: key,
        Value: ns ? item.value : item,
        LocalName: ns ? item.local : '',
        URI: ns ? item.uri : '',
        Type: 'CDATA',
      }));
      events.push(call('startElement', ...names(tag), attrs));
    });
    parser.on('closetag', (tag) => events.push(call('endElement', ...names(tag))));
    yield call('startDocument');
    const charset =
      /^<\?xml\s[^?]*encoding=["']([\w.-]+)["']/i.exec(new TextDecoder().decode(bytes.subarray(0, 256)))?.[1] ||
      'utf-8';
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(charset, { fatal: true });
    } catch {
      vm.raise(E, 'Unsupported XML encoding');
    }
    for (let i = 0; i <= bytes.length; i += 4096) {
      const done = i + 4096 >= bytes.length;
      try {
        parser.write(decoder.decode(bytes.subarray(i, i + 4096), { stream: !done }));
        if (done) parser.close();
      } catch (e) {
        vm.raise('org/xml/sax/SAXParseException', String(e));
      }
      yield* events;
      events.length = 0;
      if (done) break;
    }
    yield call('endDocument');
  });
}
