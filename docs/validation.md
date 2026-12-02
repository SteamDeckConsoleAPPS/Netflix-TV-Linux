# Validation checkpoint

December 2, 2026. This is a development checkpoint, not a stable-release certification.

## Automated checks

| Check | Result | Scope |
| --- | --- | --- |
| JavaScript suite with separately supplied original-artifact contract fixtures | 184 passed, 2 skipped, 0 failed | Configuration, profiles, networking, UI contracts, input, text, frame queues, cancellation and diagnostics. |
| Python/native suite with the rebuilt combined viewer | 52 passed, 0 skipped, 0 failed | Native boundaries, synthetic CDM policy callbacks, SDL input, text rasterization, rounded descendants, I420/RGBA rendering and CPU-side telemetry. |
| JavaScript syntax and Git whitespace checks | Passed | Repository JavaScript and patch formatting. |

The two skipped JavaScript checks require an explicit NVIDIA hardware-test opt-in. Clear NVDEC H.264 and HEVC Main/Main10 decoding had passed earlier on the same development machine; those GPU probes were not repeated during this checkpoint so ongoing playback could remain untouched. CI does not contain proprietary original-artifact fixtures and skips the corresponding optional contracts.

The final native pixel checks explicitly selected Mesa software rendering in an offscreen context. They did not load a replacement viewer into the user's running application. The combined viewer candidate SHA-256 was `90c46513b8da884892077462c41280bd807a187c2552e6f8783b2bfabb8dcca0`.

## Manual playback evidence

The existing Linux development session demonstrated protected H.264 playback with actual decoded **1920 × 1080** frames. The user confirmed the higher-resolution picture, but still reported momentary picture freezes and later whole-system freezes. Neither zero recorded drops nor passing synthetic tests establishes smooth playback.

At initial publication, the ongoing session had not been restarted to apply the new source/request cleanup, hybrid input, corner fixes or policy-probe code. A later controlled launch of the published helpers again decoded **1920 × 1080** through the I420 path. Actual current-Home appearance, full mouse/touch navigation and sustained playback regression testing remain required. The screenshots in the README are earlier compatibility captures and are labeled accordingly.

No physical Steam Deck, Android/Android TV or macOS validation is claimed. Packaging and automatic TV UI updates remain pending.

## UHD evidence

A separate, nonpersistent, network-isolated CDM probe reported `usable` for a policy with no minimum HDCP and `output-restricted` for HDCP 2.2. It did not create sessions, request licenses or access the account store. This measures a restriction in the current CDM/host combination, not a physical-monitor capability or successful UHD playback.

See [the UHD investigation](uhd-investigation.md) and [video-quality report](video-quality.md) for the evidence, boundaries and next steps. Raw diagnostics, account state, media, fonts, CDM binaries and original UI bundles are not part of this source checkpoint.

## Next manual check

After the current viewing session ends, launch the rebuilt application with H.264 and verify Home corners/focus borders, mouse/wheel/touch navigation, profile switching, title switching, subtitles and sustained 1080p playback. Compare a second PC and display backend to isolate the reported system-wide freezes. UHD and protected-output integration remain a separate investigation.
