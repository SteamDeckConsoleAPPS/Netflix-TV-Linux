# AppImage previews

Two separate candidates are published under [GitHub Releases](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/releases):

| Channel | Branch | Playback path | Purpose |
| --- | --- | --- | --- |
| Main | `main` | H.264, software decode, I420 rendering | Working 1080p checkpoint for laptop testing. |
| HEVC | `hevc` | HEVC/H.264 software; optional NVIDIA NVDEC | Experimental initialization diagnostics; known playback stops. |

Both packages are previews. Physical Steam Deck and broad fresh-machine testing are pending. Netflix 4K/HDR is not established.

## First launch

1. Download the matching x86_64 `.AppImage` and `SHA256SUMS` from the same release.
2. Verify its checksum and make the file executable in your file manager, or run `chmod +x Netflix-TV-Linux-*.AppImage`.
3. Open it. Accept the first-run component download from Netflix and Google, then sign in inside Netflix. The downloaded components remain in your local storage.

The AppImage contains application code and redistributable tools. Netflix UI assets and Google's playback component are acquired separately; no account state is shipped. A Netflix subscription with access to the selected content is required.

The first launch needs an internet connection and can take longer. If setup is interrupted, launch again. Application profiles stay under the standard XDG `netflix-tv` data directory. Main uses the default profile; HEVC uses `hevc-preview`. Packaged configurations live separately under `~/.config/netflix-tv-appimage/` and do not replace the source application's `config.json`.

For a machine without FUSE:

```sh
APPIMAGE_EXTRACT_AND_RUN=1 ./Netflix-TV-Linux-…AppImage
```

## Diagnostics

Run the image from a terminal:

```sh
./Netflix-TV-Linux-…AppImage --check
./Netflix-TV-Linux-…AppImage --check-graphics
./Netflix-TV-Linux-…AppImage --startup-status
./Netflix-TV-Linux-…AppImage --setup
```

`--check` tests the packaged tools without signing in or starting a movie. It does not connect to a display or certify playback. `--check-graphics` creates a hidden SDL/GLES3 context, compiles the renderer's shaders and checks a synthetic pixel. It requires a graphical session but no Netflix assets or account. An explicit `--display-backend x11` or `--display-backend wayland` overrides automatic selection; X11 is preferred when both sessions are available.

`--startup-status` prints the last per-channel startup result. It contains fixed error codes and package identity only, with no account contents, raw native errors or media. It is stored as an owner-private file in `~/.local/state/netflix-tv-appimage/startup-main.json` (or `startup-hevc.json`; an absolute `XDG_STATE_HOME` is respected). Check this result before rerunning a check, because the next operation replaces it. Normal window closure is recorded separately from renderer failure.

`--setup` explicitly requests missing component downloads from a terminal and works without opening the first-run question dialog. The component notice and Widevine terms are printed there. A broken graphical dialog is reported as a failure rather than user cancellation. `--assets-dir /absolute/path` selects an existing owned asset set when needed.

For Steam Deck, add the AppImage itself as a non-Steam application and leave Steam's compatibility-tool override disabled. This is a Linux executable, so do not select Proton for it. If mounting fails, retry with `APPIMAGE_EXTRACT_AND_RUN=1`; the image runtime includes its FUSE client, so an arbitrary `libfuse2` installation is not an established fix. Physical Steam Deck startup validation remains pending.

The package uses the host's Wayland/X11/XCB/xkbcommon and graphics drivers together. A bundled older Wayland client previously prevented a newer Mesa EGL driver from loading. The corrected library boundary passes actual GLX and EGL rendering under a private Xvfb display with CPU Mesa; that result does not identify every possible Steam Deck failure.

Do not post cookies, account files, CDM stores, licenses or raw private logs in public issues. Report the release version, distribution, GPU, selected channel, safe error code and observed video resolution.

## HEVC diagnostics

Use the separately named HEVC image only for experiments. Its software decoder must pass the bundled clear HEVC8/Main10 probes; NVIDIA NVDEC remains an explicit option. Software probes do not prove playback smoothness on your CPU. A failed initialization can occur before any CDM decrypt operation; it must not be interpreted as a `NoKey` result or an HDCP refusal. The channel preserves the first initialization failure in a fixed-code, owner-private diagnostic file.

## Reproducible packaging

`packaging/build-appimage.sh CHANNEL VERSION` builds the native helpers and runtime dependencies in an Ubuntu 22.04 container, then generates the AppImage and checksum. The source revision and bundled native helper hashes are recorded in the package manifest and release `build-info.json`. Container packages and upstream downloads still require network access; reproducible source selection does not imply byte-identical images.
