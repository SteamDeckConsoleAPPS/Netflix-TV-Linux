Experimental Linux x86_64 HEVC AppImage. The working H.264 preview remains separate on `main`.

**Software HEVC decoding is checked before use**, including on AMD/Intel systems. NVIDIA NVDEC remains an explicit option. This does not establish hardware acceleration on AMD/Intel or smooth playback on every CPU. HEVC Netflix playback has decoded actual 1920 × 1080 frames on the development PC, but sessions have stopped with a missing native track initialization. This candidate records the first initialization failure separately from later decryption errors. The exact rejected metadata is still under investigation.

**Netflix 4K has not worked.** Clear-media 4K decoder tests are not proof of Netflix UHD authorization or protected output.

First run downloads required external components from their official servers. Sign in again in the separate `hevc-preview` local profile. No account state is included in this package; the main configuration is not changed.

For ordinary viewing, download the **main** H.264 preview instead.
If FUSE is unavailable: `APPIMAGE_EXTRACT_AND_RUN=1 ./Netflix-TV-Linux-…AppImage`.
