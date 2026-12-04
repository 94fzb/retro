import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFullscreenController,type FullscreenMode} from '../src/platform/fullscreen';
import {createPhoneKeyMap} from '../src/platform/handset/keyboard';

function fixture(request: () => Promise<void>) {
  const doc = Object.assign(new EventTarget(), {
    fullscreenElement: null as HTMLElement | null,
    async exitFullscreen() {
      this.fullscreenElement = null;
      this.dispatchEvent(new Event('fullscreenchange'));
    },
  });
  const element = {ownerDocument:doc,isConnected:true,requestFullscreen:request} as unknown as HTMLElement;
  const modes: FullscreenMode[] = [];
  const controller = createFullscreenController(element, mode => modes.push(mode));
  return {controller,doc,element,modes};
}

test('a denied native request falls back and Escape exits page mode',async () => {
  const {controller,doc,modes} = fixture(async () => {throw Error('denied');});
  await controller.enter();
  doc.dispatchEvent(Object.assign(new Event('keydown'), {key:'Escape'}));
  assert.deepEqual(modes,['page','off']);
  controller.dispose();
});

test('dispose during a pending native request releases only its own element',async () => {
  let finish!: () => void;
  const {controller,doc,element,modes} = fixture(() => new Promise<void>(resolve => {finish=resolve;}));
  const pending = controller.enter();
  controller.dispose();
  doc.fullscreenElement = element;
  finish();
  await pending;
  assert.equal(doc.fullscreenElement,null);
  assert.deepEqual(modes,[]);
  const other = {} as HTMLElement;
  doc.fullscreenElement = other;
  await controller.exit();
  assert.equal(doc.fullscreenElement,other);
});

test('phone shortcuts select physical switches with independent host overrides',() => {
  const key = createPhoneKeyMap({Q:null,a:'SoftLeft'});
  assert.equal(key('q'),undefined);
  assert.equal(key('A'),'SoftLeft');
  assert.equal(key('F1'),'SoftLeft');
  assert.equal(key('E'),'SoftRight');
  assert.equal(key('Backspace'),'SoftRight');
  assert.equal(key('Enter'),'Enter');
  assert.equal(key('Escape'),undefined);
  assert.equal(createPhoneKeyMap()('Q'),'SoftLeft');
});
