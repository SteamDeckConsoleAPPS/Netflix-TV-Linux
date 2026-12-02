# Netflix TV/Console App for Linux

A controller-focused Netflix client for Linux, with a TV interface for the couch and Steam Deck.

[Ελληνικά](README.el.md) · [Roadmap](#roadmap) · [Development](#development) · [Credits](#credits)

**Status: early development.** The default entry launches the original TV interface through the integrated compatibility runtime. Sign-in, profile selection and actual film/episode playback have been confirmed on the development PC. An initial run decoded **768 × 432**; a later instrumented playback adapted from **1280 × 720 to 1920 × 1080**, verified in decoded frames. The active interface is still the older TV layout. This is a working development result, not a stable-release claim.

## The experience

The goal is simple: open the app, choose your profile, browse with a controller and watch without switching to a desktop browser. TV mode comes first; Desktop mode will follow on the same core.

| Area | Current scope |
| --- | --- |
| Application core | Local configuration, private application paths, verified bundle loading and bounded network requests |
| TV runtime | Original interface is the default backend; sign-in, profile selection and playback confirmed locally with the older TV layout |
| Native components | Scene rendering, controller input, image/text support and a separate media host |
| Netflix assets | Supplied separately at runtime; original interface bundles, fonts and the CDM are not included in this repository |
| Playback | Actual playback and subtitles observed; a measured stream reached 1920 × 1080 after adaptation, with broader quality and reliability testing pending |
| Steam Deck | A target platform; physical SteamOS testing is pending |

1080p has been observed in a local test; quality is not guaranteed across titles or devices. 4K and HDR playback remain unverified. A codec being available does not establish that Netflix will authorize a particular stream.

## Screenshots

The original TV Home running through this application on the development PC. This capture shows the current older navigation layout; the newer layout is still being integrated.

![Original Netflix TV Home in the Linux application](docs/screenshots/tv-home-compatibility.jpg)

## Development

The project separates the application shell from configuration, networking, bundle loading, rendering and media. The integrated TV compatibility backend is kept intact while these boundaries are improved; the separate native-contract diagnostic engine is opt-in. This allows TV and future Desktop mode to share account state and settings without coupling their interfaces.

```text
src/app/       Application entry point
src/core/      Configuration, paths, network and TV runtime integration
src/runtime/   Integrated TV compatibility and media backend
src/native/    Native rendering and media components
scripts/       Development and build tools
test/          Automated checks
```

Use a supported Node.js release, Python 3 and the native build dependencies reported by the build tool. No Netflix credentials or external assets are needed to run the core tests.

```sh
npm test
python3 -m unittest discover -s test -p '*_test.py' -v
node src/app/main.cjs --help
node src/app/main.cjs --check
```

### Launch the TV application

Build the native helpers, then select an owned external runtime asset set and an explicit application CA file:

```sh
python3 scripts/build-native.py
npm start -- --assets-dir /absolute/path/to/assets --ca-file /absolute/path/to/public-ca.pem
```

The window stays open until it is closed. `--seconds 25` is available for bounded development tests. `--display-backend x11` is the tested path on this development PC; Wayland remains a separate validation target.

`scripts/import-runtime-assets.py` imports a compatible owned runtime asset set into private application storage without replacing existing sets. It never uploads the assets. The selected asset directory supplies the TV scripts, boot configuration, fonts and optional CDM; these are kept outside the repository. Local settings can be stored in the XDG configuration directory as `netflix-tv/config.json`.

### TV navigation preference

`--ui-mode service` is the default: it preserves the interface selected by Netflix. The experimental `--ui-mode modern` requests the original newer top-navigation branch when the selected bundle and its original device and profile eligibility checks support it:

```sh
npm start -- --assets-dir /absolute/path/to/assets --ca-file /absolute/path/to/public-ca.pem --ui-mode modern
```

The equivalent local JSON setting is `"uiMode": "modern"`. The preference is pinned to the audited `20261016_37301` bootstrap checksum. Unknown bundles, unsupported devices, and ineligible kids or right-to-left profiles retain the service-selected interface. The app does not invent navigation items or account access; the menu data must come from the service. **Rendering of the modern branch has not yet been verified in the live application.**

Each member-interface run writes a private `ui-preference.json` in its run directory, normally under `$XDG_STATE_HOME/netflix-tv/runs/` or `~/.local/state/netflix-tv/runs/`. It records the requested mode and a short eligibility reason, such as `waiting-for-profile`, `device-ui-not-supported`, `kids-profile-not-supported` or `unsupported-ui-build`, without account contents. `modern-preferred` means the guarded preference was selected; it does not prove that the modern menu rendered. The report keeps `modernRenderingObserved: false` until rendering is independently verified.

Playback diagnostics in the same private run directory compare the service's offered video representations (`playback-offer.json`), the selected representation (`playback-selection.json`) and actual decoded dimensions/frame counters (`media-quality-N.json`). They retain dimensions, codec, bitrate and counters, without titles, account identifiers, URLs, media payloads or licenses. Buffered frames can delay a visible resolution change after selection. These reports are not uploaded automatically.

### Newer bundle diagnostics

Fetch the pinned initial newer bundle into the local application data directory:

```sh
npm run bundle:fetch -- --catalog config/bundles/member-20261127.json
node src/app/main.cjs --diagnostic --bundle-manifest /absolute/path/to/manifest.json --seconds 10
```

This downloads four initial scripts with exact byte counts and SHA-256 checks. This diagnostic path is separate from the default TV application; completing the newer member startup and its native contracts remains in progress.

Certificate and hostname verification remain enabled. The diagnostic runner reports unsupported native contracts explicitly. Automated checks establish only the behavior covered by those checks; the confirmed user playback does not establish compatibility across titles, devices or stream qualities.

## Roadmap

- [x] Confirm sign-in, profile selection and actual film/episode playback on the development PC.
- [ ] Complete native rendering contracts and verify the original modern navigation branch.
- [ ] Verify Home, Shows, Movies, My Netflix and title details across navigation flows.
- [ ] Verify controller focus, search, scrolling and on-screen keyboard behavior.
- [ ] Improve and measure playback quality; verify subtitles, audio selection, title switching and return to browsing.
- [ ] Test installation and controller behavior on Steam Deck / SteamOS.
- [ ] Add release packaging and update handling.
- [ ] Add Desktop mode using the shared core and the desktop interface.

## Contributing

Keep changes focused and include the actual check results. For a runtime issue, report the app revision, Linux distribution and a short description of the affected flow. Remove account details, pairing codes, cookies and media URLs before sharing diagnostics.

This is an unofficial project and is not affiliated with or endorsed by Netflix.

## Credits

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
