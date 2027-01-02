// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {simulatedBattery, type BatteryState, type HandsetBattery} from '../src/core/handset/devices';
import {installLibrary} from '../src/core/j2me/library';
import {VM} from '../src/core/j2me/vm';

const levelKey = 'com.nokia.mid.batterylevel';
function systemProperty(battery?: HandsetBattery) {
  const vm = new VM({properties: {}, files: new Map(), midlets: []}, {battery});
  installLibrary(vm);
  const method = vm.natives.get('java/lang/System.getProperty(Ljava/lang/String;)Ljava/lang/String;')!;
  return (key: string) => method.fn(null, [key]);
}

test('Nokia battery property reads the current handset percentage only on demand', () => {
  let state: BatteryState = simulatedBattery;
  let reads = 0;
  const get = systemProperty({read() { reads++; return state; }});
  assert.equal(get('microedition.encoding'), 'UTF-8');
  // UC Browser and Opera Mini use these properties to identify Motorola devices.
  assert.equal(get('BatteryLevel'), null);
  assert.equal(get('batterylevel'), null);
  assert.equal(get('com.nokia.mid.batterystatus'), null);
  assert.equal(reads, 0);
  assert.equal(get(levelKey), '100');
  state = {source: 'browser', level: 0.456, charging: true};
  assert.equal(get(levelKey), '46');
  state = {...state, level: 0, charging: false};
  assert.equal(get(levelKey), '0');
  assert.equal(reads, 3);
});

test('missing or invalid battery readings preserve MIDP unsupported property behavior', () => {
  assert.equal(systemProperty()(levelKey), null);
  for (const level of [NaN, -1, 2]) {
    assert.equal(systemProperty({read: () => ({...simulatedBattery, level})})(levelKey), null);
  }
});
