# TinySynth

Adapted from https://github.com/g200kg/webaudio-tinysynth, npm version 1.1.3 (Apache-2.0).

The oscillator synthesis and GM instrument tables are retained. Changes: remove the custom-element GUI and global wrapper, export an ES module, inject an existing AudioContext, make the cleanup timer optional, remove initialization logging and warm-up notes, let the host control autoplay unlocking, track oscillator/buffer sources (including percussion) and add dispose(). The built-in MIDI sequencer is unused; the project parses bounded SMF data and schedules MIDI events itself.

The adapted source is checked in; no runtime npm dependency or remote soundfont is needed. See tinysynth-LICENSE.txt. Builds include the license, this modification notice and the adapted source under dist/licenses and dist/sources/tinysynth.

# JSNES hardware

Source: [JSNES](https://github.com/bfirsh/jsnes), npm `jsnes@2.1.0`, Apache-2.0, Ben Firshman and contributors. The license at `../../licenses/browser/jsnes-Apache-2.0.txt` is identical to the upstream LICENSE. The upstream npm tarball integrity is `sha512-LUa++E5Dfs1A6ZYB5HiSOR4JrUzrZEXGLZ5Imczhu9lkg7f+94SqnLZ/MXwGa7oc02+j/xYyHR0azGQ6LCU68g==`.

The `jsnes/` directory retains the controller, cartridge parser, mappers, APU, tables and serialization helpers. The CPU uses plain cartridge reads. The PPU passes resolved background and sprite rows to Retro's display path and maintains the visibility map alongside the native buffer. `tile.ts` replaces the whole-tile sprite loop with an evaluated scanline and tracks CHR revisions for texture lookup. `../core/nes/hardware.ts` adapts the CPU/PPU/APU scheduling and save format to the shared worker. The browser shell, cheats and npm entry point are omitted.
