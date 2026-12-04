# TinySynth

Adapted from https://github.com/g200kg/webaudio-tinysynth, npm version 1.1.3 (Apache-2.0).

The oscillator synthesis and GM instrument tables are retained. Changes: remove the custom-element GUI and global wrapper, export an ES module, inject an existing AudioContext, make the cleanup timer optional, remove initialization logging and warm-up notes, let the host control autoplay unlocking, track oscillator/buffer sources (including percussion) and add dispose(). The built-in MIDI sequencer is unused; the project parses bounded SMF data and schedules MIDI events itself.

The adapted source is checked in; no runtime npm dependency or remote soundfont is needed. See tinysynth-LICENSE.txt. Builds include the license, this modification notice and the adapted source under dist/licenses and dist/sources/tinysynth.
