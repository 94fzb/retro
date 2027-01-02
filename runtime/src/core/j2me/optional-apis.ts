// SPDX-License-Identifier: MIT
import type { VM } from './vm.js';

// Optional handset APIs for a keypad device with no background services.
export function installOptionalApis(vm: VM) {
  const C = vm.nativeClass.bind(vm),
    N = vm.native.bind(vm);
  const sensors = 'javax/microedition/sensor/';
  C(sensors + 'SensorManager');
  C(sensors + 'SensorInfo');
  for (const args of ['Ljava/lang/String;', 'Ljava/lang/String;Ljava/lang/String;']) {
    N(sensors + 'SensorManager', 'findSensors', '(' + args + ')[L' + sensors + 'SensorInfo;',
      () => vm.array('L' + sensors + 'SensorInfo;', 0), true);
  }

  // This keypad profile cannot deliver Nokia touch gestures.
  const gestures = 'com/nokia/mid/ui/gestures/';
  const zone = gestures + 'GestureInteractiveZone';
  const gestureManager = gestures + 'GestureRegistrationManager';
  C(zone);
  C(gestureManager);
  C(gestures + 'GestureListener');
  C(gestures + 'GestureEvent');
  N(zone, '<init>', '(I)V', (s, [mask]) => { s.mask = mask; });
  N(gestureManager, 'register', '(Ljava/lang/Object;L' + zone + ';)Z', (_, [target, area]) => {
    vm.nonnull(target);
    vm.nonnull(area);
    return 0;
  }, true);
  N(gestureManager, 'setListener', '(Ljava/lang/Object;L' + gestures + 'GestureListener;)V',
    (_, [target]) => { vm.nonnull(target); }, true);

  const keyboard = 'com/nokia/mid/ui/VirtualKeyboard',
    listener = 'com/nokia/mid/ui/KeyboardVisibilityListener';
  C(keyboard);
  C(listener);
  N(keyboard, 'isVisible', '()Z', () => 0, true);
  N(keyboard, 'getHeight', '()I', () => 0, true);
  // No soft keyboard is attached, so there are no visibility events or commands.
  N(keyboard, 'setVisibilityListener', '(L' + listener + ';)V', () => {}, true);
  N(keyboard, 'hideOpenKeypadCommand', '(Z)V', () => {}, true);
  const ui = 'com/nokia/mid/ui/lcdui/',
    utils = ui + 'LCDUIUtils',
    display = 'Ljavax/microedition/lcdui/Display;',
    screen = 'Ljavax/microedition/lcdui/Displayable;';
  C(utils);
  C(ui + 'DisplayStateListener');
  N(
    utils,
    'isDisplayActive',
    '(' + display + ')Z',
    (_, [d]) => {
      vm.nonnull(d);
      return +!vm.paused;
    },
    true
  );
  N(
    utils,
    'setDisplayStateListener',
    '(' + display + 'L' + ui + 'DisplayStateListener;)V',
    (_, [d, l]) => {
      vm.nonnull(d).stateListener = l;
    },
    true
  );
  for (const suffix of ['', 'Ljava/lang/String;', 'Ljava/lang/String;Ljavax/microedition/lcdui/Image;']) {
    N(
      utils,
      suffix ? 'setCurrent' : 'setCurrentNoWaitForForeground',
      '(' + display + screen + suffix + ')V',
      (_, [d, s]) => {
        vm.nonnull(d);
        vm.setScreen(s);
      },
      true
    );
  }
  const indicator = ui + 'Indicator',
    managerClass = ui + 'IndicatorManager';
  C(indicator);
  C(managerClass);
  const indicators: any[] = [];
  let indicatorManager: any;
  N(indicator, '<init>', '(ILjavax/microedition/lcdui/Image;)V', (s, [type, icon]) => {
    s.type = type;
    s.icon = icon;
  });
  N(indicator, 'setIcon', '(Ljavax/microedition/lcdui/Image;)V', (s, [icon]) => {
    s.icon = icon;
  });
  N(
    managerClass,
    'getIndicatorManager',
    '()L' + managerClass + ';',
    () => (indicatorManager ??= vm.object(managerClass)),
    true
  );
  N(managerClass, 'appendIndicator', '(L' + indicator + ';Z)I', (_, [item, active]) => {
    vm.nonnull(item);
    if (indicators.includes(item)) vm.raise('java/lang/IllegalArgumentException');
    if (indicators.length >= 16) vm.raise('java/lang/IllegalStateException');
    item.active = active;
    return indicators.push(item) - 1;
  });
  const content = 'javax/microedition/content/',
    registry = content + 'Registry',
    server = content + 'ContentHandlerServer';
  // CHAPI requests can be assembled locally. With no external handler,
  // Registry.invoke raises a catchable ContentHandlerException before dispatch.
  const invocation = content + 'Invocation';
  C(invocation);
  N(invocation, '<init>', '()V', s => { s.responseRequired = 1; });
  for (const field of ['URL', 'Type', 'Action', 'ID']) {
    N(invocation, 'set' + field, '(Ljava/lang/String;)V', (s, [value]) => { s[field] = value; });
    N(invocation, 'get' + field, '()Ljava/lang/String;', s => s[field] ?? null);
  }
  N(invocation, 'setData', '([B)V', (s, [data]) => { s.payload = data; });
  N(invocation, 'getData', '()[B', s => s.payload ?? vm.array('B', 0));
  N(invocation, 'setResponseRequired', '(Z)V', (s, [required]) => { s.responseRequired = required; });
  N(invocation, 'getResponseRequired', '()Z', s => s.responseRequired);
  N(invocation, 'getStatus', '()I', () => 1); // Invocation.INIT
  N(invocation, 'getInvokingAppName', '()Ljava/lang/String;', () => null);
  C(registry);
  C(content + 'ContentHandler');
  C(server, 'java/lang/Object', [content + 'ContentHandler']);
  C(content + 'ContentHandlerException', 'java/io/IOException');
  const servers = new Map<string, any>();
  N(
    registry,
    'getServer',
    '(Ljava/lang/String;)L' + server + ';',
    (_, [name]) => {
      vm.nonnull(name);
      const key = typeof name === 'string' ? name : name.value;
      if (
        !Object.entries(vm.jar.properties).some(
          ([k, v]) => /^microedition-handler-\d+$/.test(k) && String(v).split(',')[0].trim() === key
        )
      )
        vm.raise('javax/microedition/content/ContentHandlerException', 'No registered handler');
      if (!servers.has(key)) servers.set(key, vm.object(server));
      return servers.get(key);
    },
    true
  );
  N(
    registry,
    'getRegistry',
    '(Ljava/lang/String;)L' + registry + ';',
    (_, [name]) => {
      vm.nonnull(name);
      return vm.object(registry);
    },
    true
  );
  N(registry, 'invoke', '(L' + content + 'Invocation;)Z', () =>
    vm.raise(content + 'ContentHandlerException', 'External launch unavailable')
  );
  N(server, 'setListener', '(L' + content + 'RequestListener;)V', (s, [l]) => {
    s.listener = l;
  });
  N(server, 'getRequest', '(Z)L' + content + 'Invocation;', (s, [wait]) => {
    if (wait) vm.raise('java/lang/IllegalStateException', 'Blocking requests unavailable');
    return null;
  });
  const push = 'javax/microedition/io/PushRegistry';
  C(push);
  N(push, 'listConnections', '(Z)[Ljava/lang/String;', () => vm.array('Ljava/lang/String;', 0), true);
  N(
    push,
    'unregisterConnection',
    '(Ljava/lang/String;)Z',
    (_, [name]) => {
      vm.nonnull(name);
      return 0;
    },
    true
  );
  N(
    push,
    'registerConnection',
    '(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V',
    () => vm.raise('java/io/IOException', 'Push unavailable'),
    true
  );
  const manager = 'javax/microedition/amms/GlobalManager';
  C(manager);
  N(
    manager,
    'getControl',
    '(Ljava/lang/String;)Ljavax/microedition/media/Control;',
    (_, [name]) => {
      vm.nonnull(name);
      return null;
    },
    true
  );
  N(
    manager,
    'createMediaProcessor',
    '(Ljava/lang/String;)Ljavax/microedition/amms/MediaProcessor;',
    () => vm.raise('javax/microedition/media/MediaException', 'Media processing unavailable'),
    true
  );
  const location = 'javax/microedition/location/',
    criteria = location + 'Criteria',
    provider = location + 'LocationProvider';
  C(criteria);
  C(provider);
  N(criteria, '<init>', '()V', (s) => {
    s.CostAllowed = 1;
  });
  for (const key of ['AddressInfoRequired', 'AltitudeRequired', 'CostAllowed', 'SpeedAndCourseRequired']) {
    N(criteria, 'set' + key, '(Z)V', (s, [value]) => {
      s[key] = value;
    });
    N(criteria, 'is' + key, '()Z', (s) => s[key] ?? 0);
  }
  for (const key of [
    'HorizontalAccuracy',
    'VerticalAccuracy',
    'PreferredPowerConsumption',
    'PreferredResponseTime',
  ]) {
    N(criteria, 'set' + key, '(I)V', (s, [value]) => {
      if (value < 0 || (key === 'PreferredPowerConsumption' && value > 3))
        vm.raise('java/lang/IllegalArgumentException');
      s[key] = value;
    });
    N(criteria, 'get' + key, '()I', (s) => s[key] ?? 0);
  }
  N(provider, 'getInstance', '(L' + criteria + ';)L' + provider + ';', () => null, true);
  const uuid = 'javax/bluetooth/UUID',
    base = '00001000800000805F9B34FB';
  C(uuid);
  N(uuid, '<init>', '(J)V', (s, [n]) => {
    if (n < 0n || n > 0xffffffffn) vm.raise('java/lang/IllegalArgumentException');
    s.uuid = n.toString(16).toUpperCase().padStart(8, '0') + base;
  });
  N(uuid, '<init>', '(Ljava/lang/String;Z)V', (s, [value, short]) => {
    vm.nonnull(value);
    const text = typeof value === 'string' ? value : value.value;
    if (!/^[0-9a-f]{1,32}$/i.test(text) || (short && text.length > 8))
      vm.raise('java/lang/IllegalArgumentException');
    s.uuid = text.toUpperCase().padStart(short ? 8 : 32, '0') + (short ? base : '');
  });
  N(
    uuid,
    'equals',
    '(Ljava/lang/Object;)Z',
    (s, [other]) => +(other?.className === uuid && other.uuid === s.uuid)
  );
  N(uuid, 'toString', '()Ljava/lang/String;', (s) => s.uuid);
  N(uuid, 'hashCode', '()I', (s) => parseInt(s.uuid.slice(-8), 16) | 0);
  const device = 'javax/bluetooth/LocalDevice';
  C(device);
  C('javax/bluetooth/BluetoothStateException', 'java/io/IOException');
  N(
    device,
    'getLocalDevice',
    '()L' + device + ';',
    () => vm.raise('javax/bluetooth/BluetoothStateException', 'Bluetooth unavailable'),
    true
  );
  N(device, 'getProperty', '(Ljava/lang/String;)Ljava/lang/String;', () => null, true);
  const home = 'com/sonyericsson/homescreen/';
  C(home + 'HomescreenMIDlet', 'javax/microedition/midlet/MIDlet');
  C(home + 'Homescreen');
  N(home + 'HomescreenMIDlet', '<init>', '()V', () => {});
  N(home + 'HomescreenMIDlet', 'getHomescreen', '()L' + home + 'Homescreen;', () => null);
}
