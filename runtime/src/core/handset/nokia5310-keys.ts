// SPDX-License-Identifier: MIT
// Physical switches on the 5310 front and sides. Guest-specific key codes
// and menu actions are applied by the runtime using the handset.
function key(id: string, label: string, shortcut = id, className = '', legend = label) {
  return {id, label, shortcut, className, legend};
}
const soft = [key('SoftLeft', '左软键', 'F1'), key('SoftRight', '右软键', 'F2')];
const calls = [key('Call', '接听', 'F3', 'system-menu-key'), key('EndCall', '挂断', 'F4', 'system-home-key')];
const directions = [
  key('ArrowUp', '上', 'ArrowUp', 'up', '▲'), key('ArrowLeft', '左', 'ArrowLeft', 'left', '◀'),
  key('Enter', '确定', 'Enter', 'fire', 'OK'), key('ArrowRight', '右', 'ArrowRight', 'right', '▶'),
  key('ArrowDown', '下', 'ArrowDown', 'down', '▼'),
];
const numbers = Array.from('123456789*0#', id => key(id, id));
export const musicKeys = [
  key('Previous', '上一曲', 'MediaTrackPrevious'), key('PlayPause', '播放或暂停音乐', 'MediaPlayPause'),
  key('Next', '下一曲', 'MediaTrackNext'),
];
export const volumeKeys = [key('VolumeUp', '音量加', 'AudioVolumeUp'), key('VolumeDown', '音量减', 'AudioVolumeDown')];
export const switches = [...soft, ...calls, ...directions, ...numbers, ...musicKeys, ...volumeKeys];

export function frontKeypad<T>(group: (name: string, children: T[]) => T, button: (switchKey: ReturnType<typeof key>) => T): T[] {
  return [
    group('phone-direction-controls', [
      group('softkeys', soft.map(button)), group('system-keys', calls.map(button)), group('dpad', directions.map(button)),
    ]),
    group('keypad', numbers.map(button)),
  ];
}
