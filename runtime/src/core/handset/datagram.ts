// SPDX-License-Identifier: MIT
export const MAX_DATAGRAM=4096;
export type DatagramRequest={host:string;port:number;bytes:Uint8Array<ArrayBuffer>;signal:AbortSignal};
export type DatagramTransport=(request:DatagramRequest)=>Promise<Uint8Array<ArrayBuffer>>;
