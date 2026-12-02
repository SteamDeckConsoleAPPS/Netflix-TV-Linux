# Video quality and the 4K boundary

## Observed on December 2, 2026

The tested member client was `20261127_54832`. An earlier sanitized playback report contained eleven H.264 representations, with a highest offer of **1920 × 1080 at 6,597,000 bits/s**. No 2160p, HEVC, VP9 or AV1 representation appeared in that sample. Selected and decoded dimensions can differ while buffered frames drain. A title badge or window size does not establish stream resolution.

Later controlled protected-title playback, with a **64 MiB streaming-buffer budget and direct I420 frame transport**, selected **1920 × 1080 H.264 at 6,331,000 bits/s** and actually decoded **1920 × 1080** frames. A recorded sample exceeded 2,494 decoded frames at approximately 25.1 frames/s with zero recorded dropped frames, and the user confirmed the higher-resolution picture. This establishes real 1080p playback, not merely a 1080p offer or a resized window.

**Visible picture freezes remain, while audio continues normally. Playback is not yet demonstrated smooth or stable.** Zero recorded drops does not rule out delays before decoding, submission or display. The preceding run stopped with `VIDEO_PIPELINE_FAILED`, a generic pipeline-catch result whose underlying exception has not been identified. Four-frame CDM refill batches and native viewer stage timings are now deployed for diagnosis; their presence is not evidence that the freezes are fixed.

The earlier 8 MiB capability value could exclude higher-bitrate streams under the original player's buffer-fittability calculation. The declared 64 MiB budget now agrees with the native media-request budget. Buffer capacity and frame transport changed together, so this is not an isolated causal benchmark of either change.

These observations establish what particular requests and playback runs received, not a universal service limit or its exact cause. H.264 remains the default. The separately guarded HEVC mode described below does not establish authorized protected HEVC or UHD playback.

Read already-recorded metadata without changing playback:

```sh
node scripts/playback-status.mjs --runtime-dir /absolute/path/to/run-directory
```

Offered, selected and decoded evidence have independent timestamps. Missing, stale or future samples remain unknown; the default freshness window is 30 seconds. UHD requires width at least 3840 **and** height at least 2160 in the same representation. These files do not establish that all observations belong to the same title. The command does not change quality or request a license.

| Layer | Current evidence | Remaining work |
| --- | --- | --- |
| Profiles | H.264 through level 4.0 by default; explicit HEVC mode requires real local decoder probes. | Protected HEVC/UHD authorization remains unverified. |
| Protected-video decoder | Requires `avcC`, initializes H.264, requests 8-bit YV12. | HEVC `hvcC`, VP9 and AV1 are not implemented. |
| Test-PC graphics driver | GTX 1080 / NVIDIA 580.178.04 after reboot. Forced NVDEC decoded 3840 × 2160 HEVC 8-bit and Main10 samples. An explicit compressed-video NVDEC path is integrated experimentally. | Driver readiness alone does not establish protected-media compatibility. |
| Output protection | The CDM host's query reports failure/unknown; the bridge reports HDCP zero. | No verified hardware-secure decode/protected-output integration. Changing flags does not implement one. |
| Frame transport | Dynamic sizes support 4K textures. The explicit I420 path sends CDM-produced eight-bit planes directly to GLES; the legacy RGBA path remains available. | Diagnose the observed freezes; efficient hardware frames and separate 10-bit/HDR handling remain work. |
| Display | Two active 1920 × 1080 displays. | Their 3840 × 1080 combined desktop is not 3840 × 2160 output. Measure source resolution separately. |

A bounded test generated and decoded one **3840 × 2160 HEVC** frame using installed FFmpeg software decoding. This verifies clear-media HEVC decoding only, not the application's protected-video decoder, hardware acceleration or Netflix UHD authorization. Active playback was not interrupted.

After the user installed NVIDIA's driver and rebooted, `nvidia-smi` and the loaded kernel module both reported **580.178.04**. Two separate synthetic tests then decoded **two 3840 × 2160 frames each**, one HEVC 8-bit and one HEVC Main10. Both forced `hevc_cuvid`, CUDA hardware frames and `hwdownload`; logs showed CUDA input frames and NV12 / P010LE output respectively, with exit status zero. Neither test allowed software decoding fallback. This establishes working local **NVDEC HEVC 4K decoding**, including 10-bit input. It does not establish HDR rendering, CDM secure decoding or Netflix UHD authorization. The earlier nouveau query remains a before-installation observation, not the current driver state.

The protected-title path remains separate: the CDM decodes H.264 to system-memory YUV frames. The legacy transport converts those frames to RGBA with FFmpeg; the explicit I420 transport avoids that conversion and uploads the planes to GLES. Neither transport moves the already-completed protected decode onto NVDEC. The bundled CDM API header's codec enumeration also has no HEVC member; a new codec must not be assigned an invented ABI value. Protected-media integration must use supported APIs and retain the CDM's actual authorization/output-protection behavior.

## Experimental player integration

The default settings preserve the legacy RGBA path and H.264 profiles. New options are explicit:

```sh
npm start -- --video-decoder software --frame-format i420 --video-codecs h264-hevc
```

These require a viewer rebuilt from the matching source and the usual externally supplied TV assets. The launcher checks the viewer's `NTV1` capabilities before sending I420 frames. An older viewer is rejected rather than being sent an unreadable frame format.

- `--frame-format i420` sends CDM-produced eight-bit Y/U/V planes directly to the GLES shader. It removes the FFmpeg YUV-to-RGBA conversion for this path while retaining timing and queue bounds. The explicit BT.601 limited-range fallback matches the legacy conversion; it is not HDR signaling.
- `--video-decoder nvdec` tries the forced NVIDIA decoder on supported compressed MP4 video. Already-decoded CDM frames remain a separate path. A failed hardware attempt may fall back to software once before any output frame, without replaying partially displayed video.
- `--video-codecs h264-hevc` requires successful actual 4K Main/Main10 clear-media probes for the selected decoder at startup. Software mode forces the native FFmpeg HEVC decoder with hardware acceleration disabled; explicit NVDEC mode requires CUDA frames with no software fallback in its probe. Both use the tiny owned fixtures, exact digests and bounded time/output. Success permits only SDR HEVC Main/Main10 profiles through level 5.0; it does not establish real-time performance, protected playback or UHD authorization. No level 5.1, PRK, Dolby Vision, HDR or VAAPI capability is advertised.

The original NRDJS reads native `videoProfiles` into the manifest request and independently builds its output-protection descriptor. The experimental mode preserves the real HDCP-zero/no-engaged-output descriptor and the original license/LDL limits. Decoder support and protected-content authorization remain separate. A denied CDM operation must fail rather than forwarding encrypted bytes to another decoder.

Private `video-capabilities.json` and `media-decoder-N.json` reports distinguish the requested settings from the actual decoder path. They do not contain media payloads, licenses, account details or a claim of protected-output verification. Synthetic rendering/probe tests do not establish end-to-end Netflix UHD playback or sustained 4K performance.

The four-frame refill checks exercise queue bounds, pause/seek cancellation and end-of-stream behavior with synthetic data. Native viewer tests measure the local rendering contract. Those tests are separate from the real protected 1080p observation and from the unresolved user-visible freezes. Native stage reports describe CPU call timing, sequence uploads and swap returns; they do not prove GPU completion or physical display scanout. `buffer-policy.json` retains only a ten-second window of numeric buffer decisions, so it can be empty after selection has settled.

## Microsoft HEVC extension

The supplied `Microsoft.HEVCVideoExtensions_2.4.170.0` bundle contains Windows Media Foundation decoder and encoder extensions. Its AMD64 `HEVCDECODER_STORE.dll` imports `MFPlat.DLL`, DXGI, COM and WinRT. These components do not load directly into this native Linux/FFmpeg playback path. The package does not itself provide Netflix entitlement, a CDM or protected output. Invocation under Wine was not tested.

Bundle SHA-256: `914ea674a34856af88d3c17e37b95fa55aa75874976de951758b69ca4ab81a4f`. No codec binaries or private playback reports are distributed here.

## Different operating-system paths

Netflix documents UHD on qualifying Windows 11 systems and up to 1080p for Linux browsers. These browser requirements do not certify this experimental TV runtime. See [Windows requirements](https://help.netflix.com/en/node/23931) and [supported browsers](https://help.netflix.com/en/node/30081).

Microsoft distinguishes software DRM from hardware DRM, where sensitive processing and video samples remain hardware-protected. Installing a codec does not create that integration. See [PlayReady security levels](https://learn.microsoft.com/en-us/playready/overview/security-level).

For Pascal, NVIDIA identifies the **580 series** as the final supported Linux branch. Its proprietary kernel module supports Pascal; its open module requires Turing or later. Ubuntu's local driver tool recommended `nvidia-driver-580`. This is a hardware-acceleration step, not a Netflix 4K guarantee. See [legacy support](https://nvidia.custhelp.com/app/answers/detail/a_id/3142) and [kernel-module compatibility](https://download.nvidia.com/XFree86/Linux-x86_64/580.173.02/README/kernel_open.html).

## Validation order

1. Verify the driver/decode backend using clear 3840 × 2160 media.
2. Implement codec initialization, frame formats and transport before advertising additional profiles.
3. Integrate an authorized protected-media backend with genuine capabilities and measured output protection.
4. Compare offered representations, selection and actual decoded dimensions in controlled playback.

**Netflix 4K and HDR remain unverified.** Advertised capabilities, a synthetic sample and upscaling do not establish Netflix UHD playback.
