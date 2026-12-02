# Experimental HEVC playback

The `hevc` branch is an experimental candidate. H.264 remains the default. **Netflix 2160p playback has not been demonstrated.**

Short account-authorized HEVC tests decoded 1920 × 1080 video, including one run with 550 decoded frames, before playback stopped. The most recent diagnostic identified a missing native track initialization on the first encrypted fragment of a new chain. This is progress beyond clear synthetic decoder tests, but it does not establish sustained playback, UHD authorization or a verified protected display path.

## Running the experiment

```sh
npm start -- --video-decoder software --frame-format i420 --video-codecs h264-hevc
```

The HEVC preview defaults to software decoding so it can start on systems without NVIDIA hardware, including Ubuntu-based distributions with AMD integrated graphics. The actual laptop has not been tested yet. This explicit option requires successful local HEVC Main and Main10 probes using the selected decoder. Use `--video-decoder nvdec` to select the NVIDIA path explicitly; it must pass its own hardware probes. No VAAPI acceleration is implemented or claimed. It advertises only the measured SDR profiles through level 5.0. It does not add level 5.1, PRK, HDR or Dolby Vision profiles, change output-protection reports, or override service authorization. See [Video quality](video-quality.md) for the probe contract and [UHD investigation](uhd-investigation.md) for the separate protection limitations.

The software check forces FFmpeg’s native HEVC decoder with hardware acceleration disabled. Both two-frame, 3840 × 2160 Main/Main10 fixtures passed on the development PC. This verifies short clear-media decoding only; CPU real-time performance, protected playback and the target laptop remain unverified.

## What the new diagnostics establish

The runtime writes two small JSON reports inside its existing private run directory:

| Report | Purpose |
| --- | --- |
| `media-cdm-init-failure-<playerIndex>.json` | Retains the first failed `SET_INIT` for that player during the process lifetime. |
| `media-cdm-decrypt-failure-<playerIndex>.json` | Records the latest failed generic-decrypt operation for that player. |

Reports include a fixed phase/classification, audio/video kind, bounded local player index and operation ordinal. Only exact known CENC parser codes or native status enums are retained. The IPC operation status is distinct from a CDM status. Unknown input becomes `UNCLASSIFIED`; no raw errors, URLs, track/session identifiers, keys, licenses, media or account contents are written. Files are created atomically with owner-only permissions, and unsafe report directories are rejected.

Initialization and later decrypt failures stay separate. A failed initialization must not disappear behind a later `noinit` result. The diagnostic hooks do not alter decryption, media payloads, track registration, codec selection, or the existing failure handling.

## Current failure boundary

The native host registers a track only after initialization metadata passes validation. A later generic-decrypt `noinit` means that track key is absent; the operation has not reached CDM decryption. It is not evidence of `NoKey`, an HEVC decoder rejection, or an HDCP denial.

The current JavaScript path logs a failed `SET_INIT` and can subsequently reach `noinit`. The new first-failure report is intended to identify the original rejected field. The precise cause is still unknown. Candidate constraints include multiple protected sample descriptions, unsupported sample-group versions, ambiguous protected tracks and unsupported protection metadata; these are hypotheses until a report identifies one. A helper restart or state loss also remains possible.

Missing H.264 `avcC` metadata can disable the host's built-in H.264 decoder for an HEVC track after track registration; it does not itself fail `SET_INIT`. Generic decryption and the external HEVC decoder are a separate route.

## Validation and next step

Focused synthetic tests cover exact status parsing, CENC categories, secret-bearing unknown errors, bounded context, atomic private writes, first-init-failure preservation and separation from later decrypt errors. They exercise neither a real CDM nor a service license.

The next controlled playback test should preserve the current H.264 installation, capture the first initialization result, and compare the selected representation with actual decoded dimensions. Do not infer UHD availability from a badge, window size, profile advertisement or a short 1080p HEVC run. This branch is not a stable-release claim.
