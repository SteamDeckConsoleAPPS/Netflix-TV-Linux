# Netflix TV/Console App for Linux

> **Android TV branch:** the initial native APK builds successfully and provides controller input and local device checks. TV runtime integration, sign-in and playback are still pending. See the [Android port instructions and milestones](android/README.md). Linux playback results below apply to the existing Linux application.

**The Netflix TV experience, built for a controller and a Linux screen.**

Browse the original TV interface, choose your profile and watch in a native Linux window. Designed for the couch, with Steam Deck and SteamOS as target platforms.

[Download previews](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/releases) · [Ελληνικά](README.el.md) · [Screenshots](#screenshots) · [Build and run](#build-and-run) · [Roadmap](#roadmap) · [Credits](#credits)

[![Checks](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/actions/workflows/checks.yml/badge.svg)](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/actions/workflows/checks.yml)

> **Development preview.** Sign-in, profile selection and protected film/episode playback have been confirmed on the development PC, including actual decoded **1920 × 1080** video. Playback reliability is still being improved: visible picture freezes remain, and whole-system freezes have also been reported. Netflix 4K/HDR and physical Steam Deck testing are not complete. AppImage previews are available for fresh-machine testing.

## Download previews

| AppImage | Branch | Use |
| --- | --- | --- |
| **Main** | [`main`](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/tree/main) | Working H.264 / 1080p checkpoint. |
| **HEVC experimental** | [`hevc`](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/tree/hevc) | Software HEVC decoding experiments and first-failure stream diagnostics; playback stops are unresolved. |

Download from [Releases](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/releases). First run acquires external components from their official servers and asks you to sign in. Account state is never included in the download. See [setup, checks and limitations](docs/appimage.md). Both candidates are development previews; **neither establishes Netflix 4K**.

## What is included

| Feature | Current implementation |
| --- | --- |
| Original TV interface | Service-supplied TV scripts, catalogue, artwork and profile-dependent content, with an explicit guarded top-navigation preference. |
| Profiles and browsing | Sign-in, profile selection, Home and title-details screens observed in real runs. Complete navigation coverage is still being tested. |
| Hybrid input | Controller and keyboard focus navigation, mouse hover/click, both wheel axes, and single-finger tap/drag/swipe handling. Physical Steam Deck touch validation is pending. |
| Native rendering | SDL/OpenGL ES scenes, rounded clipping, multilingual font fallback and styled text labels. |
| Playback | Protected-title playback and subtitles observed; offered, selected and decoded resolutions are measured independently. |
| Optional I420 rendering | CDM-produced eight-bit Y/U/V planes can go directly to the GLES shader, avoiding the legacy CPU conversion to RGBA. |
| Private local state | Separate application profiles, asset sets, caches and per-run numeric diagnostics under the XDG directories. |

The TV interface and content come from Netflix. The Linux runtime implements the native rendering, input and media contracts needed to run it. Interface changes still depend on the selected build, service rollout and supported native features; automatic discovery and safe activation of new UI builds remain work in progress.

## Screenshots

These are real application captures from earlier compatibility runs. They document the original TV interface and an older top-navigation branch; they are not proof that every current TV screen or the complete 2026 design has been reproduced.

**Top navigation — original TV interface, compatibility capture**

![Original TV Home with top navigation running in the Linux application](docs/screenshots/tv-home-modern.jpg)

<details>
<summary>Service-selected navigation — earlier application capture</summary>

![Original TV Home with side navigation running in the Linux application](docs/screenshots/tv-home-compatibility.jpg)

</details>

## Controls

| Controller | Keyboard | Binding |
| --- | --- | --- |
| D-pad / left stick | Arrow keys | Move focus |
| A | Enter | Select |
| B | Esc | Back |
| X | — | Pause shortcut |
| Y | — | Search shortcut |
| LB / RB | — | Shoulder-button actions supplied to the current TV screen |
| — | F11 | Toggle window fullscreen |

The TV layout stays the same when using a pointer. Mouse hover and click select interactive items; the wheel moves between TV rows/items, including horizontal navigation. Touch supports tapping, dragging supported controls and swiping between items, with duplicate emulated mouse events suppressed. These paths have automated bridge/SDL checks; physical Steam Deck touch testing is pending.

Focus behavior, shortcuts and text entry still need testing across all TV screens and on physical Steam Deck hardware.

## Build and run

### 1. Prerequisites

- Linux, Node.js **22 or 24**, and Python 3 with **Pillow**.
- C/C++ compilers, `pkg-config`, SDL2 and OpenGL ES development libraries.
- FFmpeg with the required audio output support, a working PulseAudio-compatible audio server, `curl` and Fontconfig.
- A compatible external TV asset set. TV scripts, boot configuration, fonts and the playback CDM are supplied separately and are not included in this repository. An account with access to the selected content is required for playback.

On Debian/Ubuntu, the native/runtime dependency packages can be installed with:

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libsdl2-dev libgles2-mesa-dev \
  python3-pil ffmpeg curl fontconfig
```

Install Node.js 22 or 24 separately if the distribution's default version is older.

### 2. Build the application helpers

```sh
git clone https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux.git
cd Netflix-TV-Linux
npm run native:check
npm run native:build
```

This builds `scene_viewer` and `cdmhost` in `build/native/`. Building the host does not supply a CDM or service authorization. The source-build instructions below are an alternative to the [AppImage previews](docs/appimage.md). DEB packaging is not yet provided.

### 3. Select compatible assets and launch

The selected asset directory must contain the matching `tvui/apps/gibbontvui/<BUILD_ID>/release/` scripts and the required `boot/upgrade_policy.json` and `boot/nonmember_policy.txt` files. Protected playback additionally needs a compatible CDM under `cdm/libwidevinecdm.so`.

For an asset set containing the audited November 27 client:

```sh
npm start -- --assets-dir /absolute/path/to/assets \
  --build-id 20261127_54832 --ui-mode modern
```

The window stays open until closed. The defaults remain **H.264**, **software decoding** and the **RGBA frame transport**. Use `--help` to see all available flags.

| Option | Purpose |
| --- | --- |
| `--ui-mode service` | Preserve the service-selected interface; this is the default. |
| `--ui-mode modern` | Prefer the audited original top-navigation branch when its compatibility checks pass. |
| `--frame-format i420` | Enable the explicit I420-to-GLES path with a matching rebuilt viewer. |
| `--display-backend x11` / `wayland` | Select the SDL display backend; coverage and presentation timing remain under investigation. |
| `--ca-file /absolute/path/to/public-ca.pem` | Use an application-specific public CA bundle while retaining certificate and hostname verification. |
| `--seconds 25` | Bound a development run to 25 seconds. |

`--video-decoder nvdec` and `--video-codecs h264-hevc` are research options. The separate HEVC branch has decoded protected HEVC 1080p, but sessions still stop with unresolved stream initialization failures. **Use H.264 for the current working playback path.**

An existing compatible runtime tree can be imported with `scripts/import-runtime-assets.py`. It expects the supported `tvui/` and `port2/` source layout, creates a new private asset set, and returns its `assetsDir`; existing sets are left unchanged. Inspect the available arguments with:

```sh
python3 scripts/import-runtime-assets.py --help
```

### Local configuration

Settings can be saved in `$XDG_CONFIG_HOME/netflix-tv/config.json`, normally `~/.config/netflix-tv/config.json`:

```json
{
  "assetsDir": "/absolute/path/to/assets",
  "buildId": "20261127_54832",
  "uiMode": "modern",
  "videoCodecs": "h264",
  "videoDecoder": "software",
  "frameFormat": "rgba"
}
```

Then launch with `npm start`. Command-line arguments override the local settings. Profiles, account state, original assets and private diagnostics stay outside the source tree.

## Playback quality

**Real protected 1080p playback has been observed. Netflix 4K is not working; HDR playback remains unverified.** Local clear-media tests have separately confirmed HEVC 4K 8-bit and Main10 decoding through NVIDIA NVDEC on the development PC. That does not establish protected-media authorization, hardware-secure output, HDR rendering or end-to-end Netflix UHD playback.

The I420 renderer handles eight-bit frames with an explicit BT.601 limited-range compatibility conversion. The protected H.264 path still uses the CDM's decoder. Selecting I420 does not move that completed decode onto NVDEC.

The [video-quality investigation](docs/video-quality.md) and [UHD report](docs/uhd-investigation.md) record the current evidence and limitations. See the [validation checkpoint](docs/validation.md) and [changelog](CHANGELOG.md) for what was checked. Read already-recorded playback metadata without changing the session:

```sh
node scripts/playback-status.mjs --runtime-dir /absolute/path/to/run-directory
```

Private run reports normally live under `$XDG_STATE_HOME/netflix-tv/runs/` or `~/.local/state/netflix-tv/runs/`. They distinguish offered streams, selection, decoded dimensions and CPU-side frame/presentation timing. A quality badge, a large window or zero recorded drops does not establish smooth playback or actual UHD output.

## Development and validation

```sh
npm run check
npm test
python3 -m unittest discover -s test -p '*_test.py' -v
node src/app/main.cjs --help
node src/app/main.cjs --check
```

To enable the optional real offscreen SDL/GLES rendering tests after building the matching viewer:

```sh
NETFLIX_TV_NATIVE_VIEWER_TEST="$PWD/build/native/scene_viewer" \
  python3 -m unittest discover -s test -p '*_test.py' -v
```

Core checks use synthetic data and do not require a Netflix account. Original-artifact contract tests are optional and require separately supplied assets. Automated checks and synthetic decoder tests do not establish release readiness or playback stability.

```text
src/app/       Application entry point
src/core/      Configuration, profiles, bundles and runtime integration
src/runtime/   TV compatibility, media and service bridges
src/native/    Scene renderer, text/image helper and media host
scripts/       Build, import and diagnostic tools
test/          Offline and optional native integration checks
```

## Roadmap

- [x] Run the original TV interface, sign-in, profile selection and protected-title playback on the development PC.
- [x] Verify actual decoded 1080p and compare offered, selected and decoded video metadata.
- [x] Add guarded modern navigation, styled text and optional planar I420 rendering.
- [ ] Resolve picture freezes and investigate reports of whole-system freezes.
- [ ] Complete Home, Shows, Movies, My Netflix, search, focus and title-switching validation.
- [ ] Complete verified UI update discovery, staging, activation and rollback.
- [ ] Develop supported protected-media and output-protection integration; verify UHD/HDR separately.
- [ ] Test Steam Deck / SteamOS, handheld and docked controllers, and display backends on real hardware.
- [ ] Deliver an installer, release packages and update handling.
- [ ] Add Desktop mode using the shared application core.
- [ ] Explore an Android / Android TV backend with remote-friendly navigation for compatible TV boxes.

## Contributing

Focused changes, reproducible issues and measured results are welcome. Include the revision, distribution, graphics driver, affected flow and actual checks performed. Keep account data, pairing codes, cookies, tokens, licenses, media files and raw private diagnostics out of issues and Git.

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
