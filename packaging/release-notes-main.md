First Linux x86_64 AppImage preview, based on the working H.264 / 1080p playback checkpoint.

Download the **main** AppImage, make it executable, and launch it. First run downloads the interface and playback component directly from their official servers; sign in to Netflix in the application. No account data or proprietary playback components are included in this download.

- Original TV interface with modern navigation, controller/keyboard input, mouse, wheel and touch bridges.
- Native Linux renderer and I420 playback transport.
- Bundled application tools, built on Ubuntu 22.04; system graphics drivers remain external.
- H.264 software playback. Actual 1920 × 1080 playback was confirmed on the development PC; playback freezes remain under investigation.

**Preview limitations:** fresh-machine and physical Steam Deck validation remain incomplete. This is not a 4K/HDR release. Setup and playback depend on Netflix availability and account access.

For HEVC experiments, use the separate **HEVC preview** and [`hevc` branch](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/tree/hevc). It has known stream-initialization failures and verifies its software HEVC decoder before use.

If FUSE is unavailable: `APPIMAGE_EXTRACT_AND_RUN=1 ./Netflix-TV-Linux-…AppImage`.
See [AppImage setup and troubleshooting](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/blob/main/docs/appimage.md).
