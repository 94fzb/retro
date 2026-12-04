// SPDX-License-Identifier: MIT
// The RM-303 USB block has the OMAP UDC/OTG register layout. Model cold
// boot with no host cable: no device status changes or USB traffic occur.
export function createUsb() {
  const otg = 0x20036700, udc = 0x20036600;
  const registers = new Map();
  const resetDone = 1 << 2;
  const softReset = 1 << 1;
  return function transfer(operation: string, address: number, width: number, value: number) {
    if (width !== 4 || (operation !== 'read' && operation !== 'write')) return;
    switch (address) {
      case otg + 4: // OTG_SYSCON_1
        if (operation === 'read') return (registers.get(address) || 0) | resetDone;
        if (value & softReset) registers.clear();
        registers.set(address, value & ~(resetDone | softReset));
        return true;
      case otg + 8: // OTG_SYSCON_2
      case otg + 12: // OTG_CTRL
      case udc + 0x28: // UDC_IRQ_EN
        if (operation === 'read') return registers.get(address) || 0;
        registers.set(address, value);
        return true;
      case udc + 0x20: // UDC_DEVSTAT
        if (operation === 'read') return 0;
        return;
      case udc + 0x30: // UDC_IRQ_SRC: write one to clear pending events
        return operation === 'read' ? 0 : true;
    }
  };
}
