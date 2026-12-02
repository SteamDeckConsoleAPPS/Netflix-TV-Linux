# Changelog

## Linux startup diagnostics — 2026-12-02

- Keep host Wayland/X11/XCB/xkbcommon libraries together with the host graphics driver instead of shadowing them with older packaged clients.
- Add `--check-graphics`, which initializes SDL/GLES3, compiles shaders and checks a synthetic rendered pixel without signing in.
- Preserve graphics/backend errors and distinguish first-run dialog failure from user cancellation.
- Record fixed-code, private startup status per channel and propagate failed renderer exits to the launcher.
- Select available X11/Wayland sessions consistently and retain Gaming Mode fullscreen markers.
- Create private IPC FIFOs with the bundled Python, avoiding host coreutils loader conflicts inside the packaged environment.

Validated with synthetic GLX/EGL rendering and automated checks. The reported Steam Deck startup failure still needs a physical-device retest; these checks do not certify playback.

## Development checkpoint — 2026-12-02

### Added

- Guarded integration of the November TV client, matching build metadata and profile synchronization.
- Separate measurements for offered video, selected streams and actual decoded dimensions.
- Optional planar I420 transport and GPU color conversion, with bounded frame queues.
- Local frame-pipeline and native presentation diagnostics that omit account and media contents.
- An isolated, opt-in CDM policy probe and a documented UHD investigation.
- Synthetic HEVC Main/Main10 decoder fixtures and optional native rendering tests.
- English and Greek project documentation, screenshots, setup instructions and a development roadmap.
- Hybrid mouse/wheel/touch navigation, touch/mouse deduplication and focus-loss cancellation.

### Improved

- Redirects, decompression, native response types and verified lazy-script loading.
- Profile changes, styled episode labels, multilingual text measurement and ellipsis.
- Initial preview handling, frame cancellation and source/request cleanup.
- Native checks in CI, including explicit offscreen rendering coverage.
- Original Home/card/focus radii and shared rounded clipping across descendant content.

### Known limitations

Protected H.264 playback has reached actual decoded 1080p on the development PC. Picture freezes remain open, and momentary system-wide freezes have also been reported. Netflix UHD/HDR, complete TV-screen coverage, physical Steam Deck validation, automatic UI updates and release packaging remain incomplete. This checkpoint is not a stable-release declaration.

See [video quality](docs/video-quality.md) and the [UHD investigation](docs/uhd-investigation.md) for measured results and their limits.
