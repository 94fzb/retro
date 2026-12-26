# Third-party notices

- The MRP and RM-303 WebAssembly CPU cores use armv4t_emu and log. Sources and pinned build inputs are under native/. Their notices and the Rust runtime notices are under licenses/mrp/.
- WebAudioTinySynth uses Apache-2.0. Its adaptation notes and license are under src/vendor/.
- The NES worker includes hardware modules adapted from [JSNES 2.1.0](https://github.com/bfirsh/jsnes) by Ben Firshman and contributors (Apache-2.0). See `licenses/browser/jsnes-Apache-2.0.txt`. Retro supplies the TypeScript frame loop, CHR tile decoder and sprite renderer. The CPU reads the cartridge directly. The PPU emits native pixels and optional HD source coordinates. See `src/vendor/README.md`.
- The image scaler uses xbr-js (MIT).
- The optional browser UI components use React (MIT). Project dependency versions and checksums are in package-lock.json. Browser distributions include the relevant license texts.
- The Maven Wrapper is distributed by the Apache Software Foundation under Apache-2.0.
- RM-303 uses node-forge on browsers without SubtleCrypto. We use the BSD license option. The upstream notices are in licenses/node-forge-LICENSE.
- The shared microSD uses fatfs-wasm (MIT) and FatFs R0.16 by ChaN. See licenses/fatfs-wasm-LICENSE and licenses/FatFs-LICENSE.
- XML parsing uses saxes 6.0.0 (ISC) and xmlchars (MIT).
