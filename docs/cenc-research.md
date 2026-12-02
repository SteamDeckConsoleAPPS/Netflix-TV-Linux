# CENC metadata research

This work belongs to the `research/uhd-cenc` branch. The published `main` checkpoint and the installed, versioned native helpers remain the working playback baseline.

## Problem

The previous native media host supplied a track's default `tenc` key identifier for every sample. CENC sample groups can override encryption settings per sample. A correct implementation must resolve the complete configuration before reading auxiliary data or calling the CDM: protected/clear state, key identifier, IV length or constant IV, and encryption pattern.

This is a demonstrated implementation gap. It has **not** been established as the cause of the earlier HEVC `kNoKey` result. The failed service fragment was not retained for a matching metadata inspection, and no new service session is part of these tests.

## Experimental implementation

- Parse bounded initialization and fragment boxes, matching the protected track ID.
- Resolve supported track-level and fragment-level `sgpd` / `sbgp` `seig` descriptions.
- Apply the effective IV length while reading `senc` or external `saiz` / `saio` auxiliary data.
- Preserve clear samples and supported CENC/CBCS patterns and constant IVs.
- Populate the CDM input from the resolved configuration. Decrypted data is used only after a successful CDM result.
- Validate media ranges, auxiliary sizes, group indices and counts before processing; reject unsupported or ambiguous layouts explicitly.
- Verify clear byte ranges before transforming protected H.264 length/header bytes for the internal decoder. Full-sample ciphertext cannot be treated as a clear NAL header.

The supported subset deliberately excludes unimplemented layouts, including `sgpd` version 2, multiple protected sample descriptions, ambiguous protected-track initialization and multiple `trun` boxes in one track fragment. This is not a general-purpose ISO BMFF implementation.

## Validation and deployment boundary

Tests use locally constructed metadata and mock CDM callbacks. They exercise default and overridden configurations, track/fragment index scope, IV changes, constant IVs, clear samples, malformed input, resource bounds and native input mapping. No real content keys, licenses, media sessions or service payloads are used.

The frozen checkpoint passed **22 CENC metadata/mock-native tests**, plus **9 existing native-runtime** and **8 fake-CDM policy** tests. The CENC suite enables UBSan and standard-library assertions. Bounded-work fixtures include 65,535 NALs and 32,768 samples with 8,192 media-data boxes. Independent review found no remaining blocker within this declared subset.

Isolated candidate SHA-256: `dfa55c850b8ffa84a45e09ebf72cfd2b83704c1865ea83c6dd78b6ab5eb854f8`. No real service playback has been tested with this candidate.

```sh
python3 -m unittest discover -s test -p 'cenc_metadata_test.py' -v
python3 scripts/build-native.py --component cdm --output build/cenc-candidate
```

The separate candidate does not replace a helper loaded by playback. Actual H.264 regression testing and a controlled, authorized HEVC test remain required before merging this branch. Synthetic parser checks do not establish protected HEVC or Netflix 4K playback.

The independent [UHD investigation](uhd-investigation.md) still records an HDCP 2.2 policy restriction, missing verified output protection on the current setup, and the absence of an established hardware-secure media backend. Correct sample metadata does not satisfy those separate requirements.

## Reference contracts

The implementation was checked against the public behavior of [Chromium's MP4 box definitions](https://chromium.googlesource.com/chromium/src/+/main/media/formats/mp4/box_definitions.cc) and [track-run iterator](https://chromium.googlesource.com/chromium/src/+/main/media/formats/mp4/track_run_iterator.cc), plus [Shaka Packager's MP4 definitions](https://github.com/shaka-project/shaka-packager/blob/main/packager/media/formats/mp4/box_definitions.cc). These are external implementation references; no claim of complete normative ISO coverage is made.
