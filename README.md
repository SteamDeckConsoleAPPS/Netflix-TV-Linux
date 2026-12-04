# Netflix TV for Linux

The original Netflix television experience in a Linux window, designed for couch viewing and controller navigation.

**Working development preview.** Sign-in, profiles, films/episodes and subtitles have been confirmed. Playback also works on a physical Steam Deck; the development player has measured decoded **1920×1080** video. **Netflix 4K is not working.**

[Ελληνικά](README.el.md) · [All apps](https://github.com/SteamDeckConsoleAPPS) · [Releases](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/releases)

<!-- release-status:start -->
**AppImage:** [Download 0.1.0-preview.2](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/releases/tag/v0.1.0-preview.2) for Linux x86_64. This main-channel preview includes the Steam Deck startup fixes for host display-library compatibility and private playback FIFOs, plus `--check-graphics` diagnostics.

The exact AppImage passed its isolated packaged-tool, synthetic GLX/EGL and FIFO checks. Protected playback and physical Steam Deck testing of this rebuilt candidate remain pending; this is not a verified 4K release. Source: [`d0ae6ef`](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/tree/d0ae6ef824da72f8e407d138819b64e1c9315e67) on [`fix/steamdeck-startup`](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/tree/fix/steamdeck-startup). The release supplies checksums, build/validation records and both required corresponding-source archives.
<!-- release-status:end -->

## Features

- Original service-supplied TV interface, catalogue, artwork and profile-dependent content.
- Controller/keyboard focus navigation, mouse input, wheel navigation and touch handling.
- Native SDL/OpenGL ES rendering, rounded clipping, multilingual text and optional planar I420 frame transport.
- Private application profiles, caches and scalar playback diagnostics under XDG directories.
- A working H.264 playback path kept separate from experimental HEVC/UHD work.

## Screenshots

<table>
<tr><td width="50%"><img src="docs/screenshots/tv-home-modern.jpg" alt="Original TV Home — top-navigation compatibility capture." width="480" /><br />Original TV Home — top-navigation compatibility capture.</td><td width="50%"><img src="docs/screenshots/tv-home-compatibility.jpg" alt="Original TV Home — service-selected navigation capture." width="480" /><br />Original TV Home — service-selected navigation capture.</td></tr>
</table>

## Try on Steam Deck / Linux

When a verified AppImage asset is available, make it executable and open it once in Desktop Mode. Add it to Steam as a native Linux non-Steam game, **without Proton**. Use the provider's ordinary sign-in screens. First setup needs internet access; some playback runtimes request one restart.

If FUSE is unavailable, `--appimage-extract-and-run` is the fallback for supporting AppImages. Keep sandboxing enabled. Each app, build and handheld needs its own physical-device test; a development-PC playback result is a separate milestone.

## Controls

D-pad / left stick → arrows · A → Enter · B → Esc · F11 → fullscreen. Hybrid mouse, wheel and touch input are implemented.

## Validation and limits

Screenshots document real earlier compatibility runs, not a promise that every current TV rollout is identical. UI changes depend on Netflix’s selected build and service rollout. The development PC showed intermittent freezes, while the physical Steam Deck test played smoothly. Long sessions, every title, suspend/resume and complete input coverage still need testing. HEVC is experimental, and neither HEVC decoding nor a quality badge proves protected UHD/HDR playback.

[Validation](docs/validation.md) · [Video quality](docs/video-quality.md) · [UHD investigation](docs/uhd-investigation.md) · [CENC research](docs/cenc-research.md)

<details>
<summary>Source development</summary>

Requires Node.js 22/24, Python 3, C/C++ tools, SDL2/GLES, FFmpeg and Fontconfig. A compatible externally supplied TV asset set and CDM are required for source playback; no signed-in runtime is included.

```sh
npm run native:check
npm run native:build
npm run check
npm test
python3 -m unittest discover -s test -p '*_test.py' -v
```

For a supplied compatible asset set:

```sh
npm start -- --assets-dir /absolute/path/to/assets \
  --build-id 20261127_54832 --ui-mode modern
```

Use `node src/app/main.cjs --help` for source options. Keep **H.264/software decoding** as the working baseline. Original assets, account state and raw diagnostics stay outside Git.

</details>

## Credits

This is an independently developed, unofficial project, without affiliation with or endorsement by Netflix. The project's own code is distributed under the [MIT license](LICENSE).

Selected TV compatibility, media and native rendering components are adapted from [Vacuumflix](https://github.com/Ciphay/Vacuumflix), by Ciphay-dev. The application core and integration are developed in this repository.

Netflix's original interface scripts, artwork and fonts remain the property of Netflix, Inc. Widevine remains the property of Google. Those proprietary runtime assets are not included in this repository.

<details>
<summary>MIT notice for adapted components</summary>

```text
MIT License

Copyright (c) 2026 Ciphay-dev

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>


The CDM interface headers use the [Chromium CDM interface](https://chromium.googlesource.com/chromium/cdm/+/refs/heads/main/content_decryption_module.h). Their notice and the [Chromium BSD license](https://github.com/chromium/chromium/blob/main/LICENSE) are reproduced below.

<details>
<summary>Chromium CDM interface notice and BSD license</summary>

```text
Copyright (c) 2012 The Chromium Authors. All rights reserved.
Use of this source code is governed by a BSD-style license that can be
found in the LICENSE file.

Copyright 2015 The Chromium Authors

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

</details>
