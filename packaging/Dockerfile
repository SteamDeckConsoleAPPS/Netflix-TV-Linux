FROM ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb AS dependencies
ARG DEBIAN_FRONTEND=noninteractive
ARG NODE_VERSION=22.23.5
ARG NODE_SHA256=cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8
RUN sed -n 's/^deb /deb-src /p' /etc/apt/sources.list > /etc/apt/sources.list.d/netflix-tv-source.list && \
    apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config libsdl2-dev libgles2-mesa-dev python3 python3-pil \
    fontconfig fonts-noto-core ffmpeg curl openssl ca-certificates xz-utils binutils
RUN mkdir -p /out/usr/bin /out/opt/netflix-tv/native /out/opt/netflix-tv/src/fonts && \
    curl --fail --location --proto '=https' --tlsv1.2 --retry 3 \
    "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" -o /tmp/node.tar.xz && \
    echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - && \
    mkdir /tmp/node && tar -xJf /tmp/node.tar.xz -C /tmp/node --strip-components=1 && \
    cp /tmp/node/bin/node /out/usr/bin/node && \
    mkdir -p /out/usr/share/licenses/node && cp /tmp/node/LICENSE /out/usr/share/licenses/node/LICENSE
COPY packaging/bundle-native.py /bundle-native.py
FROM dependencies AS runtime
RUN python3 /bundle-native.py --runtime-only
COPY src/native /source/src/native
COPY packaging/dialog.c /source/packaging/dialog.c
RUN g++ -std=c++17 -O2 -Wno-attributes -o /out/opt/netflix-tv/native/cdmhost /source/src/native/cdmhost.cpp -ldl -pthread && \
    gcc -O2 -pthread -o /out/opt/netflix-tv/native/scene_viewer /source/src/native/scene_viewer.c $(pkg-config --cflags --libs sdl2 glesv2) -lm && \
    gcc -O2 -o /out/usr/bin/netflix-tv-dialog /source/packaging/dialog.c $(pkg-config --cflags --libs sdl2) && \
    /out/usr/bin/node --version && /out/opt/netflix-tv/native/scene_viewer --capabilities

FROM runtime AS release
RUN --mount=type=cache,target=/source-cache python3 /bundle-native.py --sources-only
