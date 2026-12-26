// SPDX-License-Identifier: MIT
import {RAM_BASE, type ArmCpu} from './cpu.js';

export const MR_SMS_RESULT = 9;
const RESULT_FLAG = 16, REPORT_FLAG = 8, ENCODING_MASK = 7;
const MAX_NUMBER = 64, MAX_CONTENT = 4096, MAX_PENDING = 64;

// Inspect only the bounded guest strings. No phone number or message is
// decoded, logged, retained for the callback or passed to a host service.
function terminated(cpu: ArmCpu, address: number, limit: number, step: number) {
  const available = RAM_BASE + cpu.size - address;
  if (address < RAM_BASE || available < step) return false;
  const bytes = cpu.read(address, Math.min(limit+step,available));
  for (let i=0; i+step<=bytes.length; i+=step) {
    if (!bytes[i] && (step===1 || !bytes[i+1])) return i>0;
  }
  return false;
}

export class MrpSms {
  private pending = 0;
  private stopped = false;

  private accept(flags: number) {
    const mask = RESULT_FLAG | REPORT_FLAG | ENCODING_MASK;
    if (this.stopped || !Number.isInteger(flags) || flags<0 || flags>mask || (flags & ENCODING_MASK)>1) return -1;
    if (flags & RESULT_FLAG) {
      if (this.pending >= MAX_PENDING) return -1;
      this.pending++;
    }
    return 0;
  }

  native(cpu: ArmCpu, number: number, content: number, flags: number) {
    const step = (flags & ENCODING_MASK)===1 ? 2 : 1;
    if (!terminated(cpu,number,MAX_NUMBER,1) || !terminated(cpu,content,MAX_CONTENT,step)) return -1;
    return this.accept(flags);
  }

  script(number: unknown, content: unknown, flags = 0) {
    if (typeof number!=='string' || !number.length || number.length>MAX_NUMBER || number.includes('\0') ||
        typeof content!=='string' || !content.length || content.length>MAX_CONTENT) return -1;
    if (!Number.isInteger(flags)) return -1;
    const wide = (flags & ENCODING_MASK)===1;
    if (wide ? content.length%2!==0 || content.startsWith('\0\0') : content[0]==='\0') return -1;
    return this.accept(flags);
  }

  takeResult() {
    if (!this.pending) return false;
    this.pending--;
    return true;
  }

  stop() { this.pending = 0; this.stopped = true; }
}
