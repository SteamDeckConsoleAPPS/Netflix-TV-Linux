# macOS ARM64 preview

This is an experimental native port of tag `v0.1.0-preview.1`, developed on
local branch `macos-arm64` and published on GitHub as `macos-version`. It
preserves the original Netflix TV UI and upstream credits.
It is **not yet a working protected Netflix player**.

## Observed on 2026-12-02

Host: MacBookAir10,1, Apple M1, 8 GB, built-in display, macOS 27.0
(26A5368g), native arm64. The system's default Node/Python were Intel builds;
builds and runtime use native ARM64 tools explicitly.

| Check | Result |
| --- | --- |
| Native window and TV welcome UI | Confirmed |
| Graphics | SDL Cocoa, OpenGL 4.1 Metal, Apple M1, GLSL 4.10 |
| Login and Home | Confirmed by user |
| Profile selection | First click can return to picker; second enters Home |
| Welcome preview | FFmpeg H.264, decoded 1920×1080; 319 decoded, 318 submitted, 1 dropped |
| Protected episode | Failed before manifest selection: tvq-pb-101 (E100) |
| Service response, repeated | PBCS-445, manifest/playapi-445: Playback not permitted by Content Usage Policies |
| Protected codec/resolution/audio | Not established; no protected episode frames decoded |
| 4K | Not achieved or claimed |

The welcome preview is not evidence of protected episode playback. The service
refusal precedes video decoding; decoder smoke tests cannot resolve or validate it.
The precise cause of the service's policy decision has not been established.

## Port

The renderer uses macOS OpenGL core with GLSL 150 sources and explicit vertex
attribute bindings. Linux retains GLES3/GLSL ES 300. ANGLE is not bundled.
SDL defaults to Cocoa on macOS. ARM64 builds use Apple's compiler, portable Unix
socket peer credentials, and macOS socket path capacity. Process cleanup verifies
UID and executable with `ps` on macOS instead of `/proc`.

Fonts include macOS fallbacks. macOS audio uses bundled ffplay; protected audio
has not been validated. Runtime tools, Python/Pillow and native dependencies are
included in the app. The local package requires macOS 27 because its Homebrew
dependencies were built for that system. It is ad-hoc signed, not notarized.

## Widevine and first run

The bootstrap selects Google's mac_arm64 Widevine 4.10.3112.0 component,
verifies its pinned SHA-256 and CRX signature, and rejects Linux/Intel binaries.
It retains the ARM64 dylib, component signature, manifest and license. Netflix
assets are fetched and verified on first run; no account or proprietary runtime
assets are included in the app or disk image.

Native `dlopen`, CreateCdmInstance interface 10 and Initialize succeeded. The
manifest advertises module 4, interface 10, hosts 10/11, and no persistent license.
A policy probe reported no-HDCP usable and HDCP 2.2 output-restricted; output
protection was not verified. These probes are not protected-playback evidence.

Widevine host verification is unresolved: the CDM exports VerifyCdmHost_0, but
the custom host has no certified host signature/integration. An Apple ad-hoc
signature does not supply Widevine host verification. This limitation has not
been proven to be the cause of PBCS-445.

References: [component availability](https://bugzilla.mozilla.org/show_bug.cgi?id=2074938),
[Chromium host files](https://chromium.googlesource.com/chromium/src/+/HEAD/media/cdm/cdm_host_files.cc),
[CDM host-verification API](https://chromium.googlesource.com/chromium/cdm/+/de15835e4369e8915bfb86744e158c847c96d936/content_decryption_module_ext.h).

## Build and run

Install ARM64 Homebrew dependencies: `node@24 python@3.13 sdl2 pkgconf ffmpeg`.
Create `.venv` with `/opt/homebrew/bin/python3.13 -m venv .venv` and install
Pillow there. Use an ARM64 shell and place `/opt/homebrew/opt/node@24/bin` and
`/opt/homebrew/bin` first in PATH.

```
.venv/bin/python scripts/build-native.py
node --test test/*.test.cjs
.venv/bin/python -m unittest discover -s test -p '*_test.py'
node scripts/check.mjs
.venv/bin/python packaging/macos/build-app.py --output '/tmp/netflix-tv-release/Netflix TV.app'
hdiutil create -volname 'Netflix TV macOS Preview' -srcfolder /tmp/netflix-tv-release -format UDZO dist/Netflix-TV-macOS-arm64-preview.dmg
```

Build into a fresh staging directory. Documents/iCloud FileProvider can add Finder
metadata during signing; local `/tmp` staging avoids that race. The build refuses
to overwrite an existing app. Open the app and sign in inside the TV UI.

Default data is under `~/Library/Application Support/netflix-tv`, cache under
`~/Library/Caches/netflix-tv`, logs under `~/Library/Logs/netflix-tv`. The profile
name is `macos-arm64-new`, independent of browser accounts. XDG overrides are
supported. The development launcher keeps data in ignored `private/` and uses
a short `/tmp` state path for Unix sockets.

Runtime diagnostics retain bounded status codes and playback-stage counters.
Never commit profiles, tokens, raw logs, downloaded assets or screenshots
containing account information.
The `.app` includes upstream license and dependency license notices.

## Local package validation

Historical local runtime checkpoint: `1ce419eb3f60d86b17efe404e4c7ae56dcb580fa`.
The packaged application displayed the original TV sign-in UI using a separate
empty smoke-test profile. Bundled ARM64 Node, Python/Pillow and FFmpeg ran.
SDL2-compat's dynamically loaded SDL3 is supplied beside its loader through an
internal relative symlink. Python bytecode writes are disabled to preserve the
bundle's signature. `codesign --verify --deep --strict` succeeded.

The ignored local artifact from that checkpoint is
`dist/Netflix-TV-macOS-arm64-1ce419e-preview.dmg`; it is not included in the
GitHub branch. Rebuild the preview from the current branch for the latest
diagnostic behavior.
`hdiutil verify` succeeded. SHA-256:
`5c9ce73e3f567e75852b18ab77023b4ceb4389b4b1d8190eb38e98f81d553e5d`.
This is a local, ad-hoc-signed macOS 27 preview, not a notarized release.

Validation: 195 JavaScript tests passed, 5 skipped; Python ran 30 tests with
4 skipped and no failures. The protected-playback investigation and subsequent
controlled E100 result are in [macos-playback-investigation.md](macos-playback-investigation.md).
No account state, raw diagnostics or screenshots were committed or packaged.
