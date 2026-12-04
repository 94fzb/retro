// SPDX-License-Identifier: MIT
// Product-independent BB5 decoding precedes board selection. The RM-303
// hardware profile is shared by software releases and regional variants.
export const handsetArmUrl = new URL('../rm303/arm.wasm?no-inline', import.meta.url);

const boards = new Map([
  ['RM-303', {
    name: 'Nokia 5310 XpressMusic',
    norBase: 0xf0000000,
    variant: 'baf3a9c3dbfa8454937db77f2b8852b124cd5a6c',
    // Public MCUSW signer shared by the 07.01, 08.32 and 10.10 KEYS records.
    // Pin it here; the image being checked must not choose its own signer.
    mcuSigner: { kty: 'RSA', e: 'Aw',
      n: '0krQil0aFUCr1W_G1psViLvLt-2XLAD7SzaN7010UnIA_ygfLPf3xz8xP9bodPtaNMRfm7KvATFqq2Jt9Bn6aXWGJpQ-jSKPTBG_aiH29XymlxaymSqol53DnVKlf3U1yzpl85NBLNoTYG9rzeKdYyoJI-wpQ6ixGjLGxZI_wSM' },
    // PA v0 signer from the matching RAP variant's KEYS record.
    paSigner: { kty: 'RSA', e: 'Aw',
      n: 'xPagnfhPO-xJJg90gOYwIDvcfShYm9Xja0GNofX9aQw3zAhb3MVayOHYp2uvf9QZ3BXhiJ3xgPP2yh7982Dmle5S-RqHpqX43AcTaS7UU-HL9wzYVNr2ZqpRvClsKSQg6Hs57gd23aa36N37Iu3bUAegBmDVySs8oiUo8zkd6Fc' },
    machine: () => import('../rm303/machine.js'),
    lcdDiagnostic: () => import('../rm303/lcd-test.js'),
    wasm: handsetArmUrl,
  }],
]);

export function boardFor(model: string) {
  const board = boards.get(model);
  if (!board) throw new Error('已识别 ' + model + '，尚缺少该机型的硬件配置');
  return board;
}
