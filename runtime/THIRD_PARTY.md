# Third-party notices

- [Liberation Sans Regular](https://github.com/liberationfonts/liberation-fonts/releases/tag/2.1.5) 2.1.5 is distributed unmodified under the SIL Open Font License 1.1. See `licenses/browser/LiberationSans-OFL.txt`. Native readers can access this font in the read-only virtual system drive. SHA-256 of the TTF in `src/vendor` is `075e71be4c58beda172ecb574a799308f04c3d054c6a5b7434954d3b0f1b28d8`.

- The [S60 logo](https://commons.wikimedia.org/wiki/File:S60_logo.png) is attributed to Nokia. The PNG is scaled and padded with transparency for platform identification. All trademark rights remain with their owners.

- The MRP and RM-303 WebAssembly CPU cores use armv4t_emu and log. Sources and pinned build inputs are under native/. Their notices and the Rust runtime notices are under licenses/mrp/.
- WebAudioTinySynth uses Apache-2.0. Its adaptation notes and license are under src/vendor/.
- The NES worker includes hardware modules adapted from [JSNES 2.1.0](https://github.com/bfirsh/jsnes) by Ben Firshman and contributors (Apache-2.0). See `licenses/browser/jsnes-Apache-2.0.txt`. Retro supplies the TypeScript frame loop, CHR tile decoder and sprite renderer. The CPU reads the cartridge directly. The PPU emits native pixels and optional HD source coordinates. See `src/vendor/README.md`.
- The image scaler uses xbr-js (MIT).
- The optional browser UI components use React (MIT). Project dependency versions and checksums are in package-lock.json. Browser distributions include the relevant license texts.
- The Maven Wrapper is distributed by the Apache Software Foundation under Apache-2.0.
- RM-303 uses node-forge on browsers without SubtleCrypto. We use the BSD license option. The upstream notices are in licenses/node-forge-LICENSE.
- The shared microSD uses fatfs-wasm (MIT) and FatFs R0.16 by ChaN. See licenses/fatfs-wasm-LICENSE and licenses/FatFs-LICENSE.
- XML parsing uses saxes 6.0.0 (ISC) and xmlchars (MIT).
- The HTML sandbox's optional DOM screenshot renderer uses html2canvas 1.4.1, css-line-break, text-segmentation, utrie and base64-arraybuffer (MIT). Their licenses are under licenses/browser/.

## MRP 公共资源

插件在 `assets/engine/mrp/mythroad/` 下按需提供 [VMRP](https://github.com/vmrp/vmrp/tree/ffe01e9fc203a830ad55b6b9636500e0fdc971b4/wasm/dist/fs/mythroad) 原始字库 system/gb12.uc2、system/gb16.uc2 和预编译模块 plugins/flaengine.mrp、plugins/ose/brwcore.mrp、ydqtwo.mrp。上游项目声明 GPL-3.0，三个预编译 MRP 的独立再分发授权尚未核实。阅读器原包包含 payment.mr，未另加支付插件。上游许可证见 `licenses/browser/VMRP-GPL-3.0.txt`。
