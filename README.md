# Netflix TV/Console App for Linux

A controller-focused Netflix client for Linux, with a TV interface for the couch and Steam Deck.

[Ελληνικά](README.el.md) · [Roadmap](#roadmap) · [Development](#development) · [Credits](#credits)

**Status: early development.** This repository contains the application foundation and a diagnostic TV runtime. It is not a finished streaming client: full TV Home, account pairing and protected film playback still need end-to-end verification in this implementation.

## The experience

The goal is simple: open the app, choose your profile, browse with a controller and watch without switching to a desktop browser. TV mode comes first; Desktop mode will follow on the same core.

| Area | Current scope |
| --- | --- |
| Application core | Local configuration, private application paths, verified bundle loading and bounded network requests |
| TV runtime | Original TV scripts run through a Linux compatibility layer; full application integration is in progress |
| Native components | Scene rendering, controller input, image/text support and a separate media host |
| Netflix assets | Supplied separately at runtime; original interface bundles, fonts and the CDM are not included in this repository |
| Playback | Requires your own Netflix account and a compatible, authorized media runtime; not yet verified end to end here |
| Steam Deck | A target platform; physical SteamOS testing is pending |

There is no verified 4K or HDR playback in this project. A codec being available does not establish that Netflix will authorize a particular stream.

## Screenshots

Screenshots will be captured from this application as its flows are verified. We do not present reference images or another application's screens as completed features of this repository.

## Development

The project separates the application shell from configuration, networking, bundle loading, rendering and media. This allows TV and future Desktop mode to share account state and settings without coupling their interfaces.

```text
src/app/       Application entry point
src/core/      Configuration, paths, network and TV runtime integration
src/native/    Native rendering and media components
scripts/       Development and build tools
test/          Automated checks
```

Use a supported Node.js release, Python 3 and the native build dependencies reported by the build tool. No Netflix credentials or external assets are needed to run the core tests.

```sh
node --test test/*.test.cjs
node src/app/main.cjs --help
node src/app/main.cjs --check
```

The development runner accepts a local, verified bundle manifest:

```sh
node src/app/main.cjs --bundle-manifest /absolute/path/to/manifest.json --headless --seconds 10
```

An optional `--ca-file` selects an explicit public certificate bundle for the application. Certificate and hostname verification remain enabled. Do not copy browser profiles, cookies or account tokens into the repository.

The diagnostic runner reports unsupported native contracts explicitly. Automated checks establish only the behavior covered by those checks; they do not prove that the current Netflix service accepts sign-in or that a film plays on a particular device.

## Roadmap

- [ ] Complete the current original TV UI startup and native rendering contracts.
- [ ] Verify profile selection, Home, Shows, Movies, My Netflix and title details.
- [ ] Verify controller focus, search, scrolling and on-screen keyboard behavior.
- [ ] Complete authorized film playback, subtitles, audio selection and return to browsing.
- [ ] Test installation and controller behavior on Steam Deck / SteamOS.
- [ ] Add release packaging and update handling.
- [ ] Add Desktop mode using the shared core and the desktop interface.

## Contributing

Keep changes focused and include the actual check results. For a runtime issue, report the app revision, Linux distribution and a short description of the affected flow. Remove account details, pairing codes, cookies and media URLs before sharing diagnostics.

This is an unofficial project and is not affiliated with or endorsed by Netflix.

## Credits

Selected native compatibility components are adapted from [Vacuumflix](https://github.com/Ciphay/Vacuumflix), by Ciphay-dev. The application core and integration are developed in this repository.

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
