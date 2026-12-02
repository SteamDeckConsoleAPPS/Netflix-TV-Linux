#ifndef NETFLIX_TV_VIDEO_FRAME_H
#define NETFLIX_TV_VIDEO_FRAME_H

#include <stdint.h>
#include "runtime_paths.h"

#define NTV_VIDEO_MAX_DIMENSION 8191u
#define NTV_VIDEO_MAX_PAYLOAD (128u * 1024u * 1024u)
#define NTV_VIDEO_RGBA 0u
#define NTV_VIDEO_I420 1u
#define NTV_VIDEO_BT601_LIMITED 1u

typedef struct {
    uint32_t width, height, sequence, format, colorspace;
    size_t header_size, payload_size, y_size, chroma_size;
} NtvVideoFrame;

static uint32_t ntv_video_le32(const unsigned char *p) {
    return (uint32_t)p[0] | (uint32_t)p[1] << 8 |
           (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

/* NTV1 deliberately preserves the old raw-FFmpeg BT.601 limited-range
 * conversion. It is an explicit compatibility fallback, not HDR metadata. */
static int ntv_video_layout(const unsigned char *header, size_t count,
                            uint64_t file_size, NtvVideoFrame *out) {
    NtvVideoFrame f = {0};
    if (!header || !out || count < 12) return -1;
    if (!memcmp(header, "NTV1", 4)) {
        if (count < 24) return -1;
        f.header_size = 24;
        f.width = ntv_video_le32(header + 4);
        f.height = ntv_video_le32(header + 8);
        f.sequence = ntv_video_le32(header + 12);
        f.format = ntv_video_le32(header + 16);
        f.colorspace = ntv_video_le32(header + 20);
        if (f.format != NTV_VIDEO_I420 || f.colorspace != NTV_VIDEO_BT601_LIMITED) return -1;
    } else {
        f.header_size = 12;
        f.width = ntv_video_le32(header);
        f.height = ntv_video_le32(header + 4);
        f.sequence = ntv_video_le32(header + 8);
        f.format = NTV_VIDEO_RGBA;
    }
    if (!f.width || !f.height || f.width > NTV_VIDEO_MAX_DIMENSION ||
        f.height > NTV_VIDEO_MAX_DIMENSION || !f.sequence) return -1;
    uint64_t y = (uint64_t)f.width * f.height;
    uint64_t chroma = ((uint64_t)f.width + 1) / 2 * (((uint64_t)f.height + 1) / 2);
    uint64_t payload = f.format == NTV_VIDEO_I420 ? y + 2 * chroma : y * 4;
    if (payload > NTV_VIDEO_MAX_PAYLOAD || file_size != f.header_size + payload) return -1;
    f.y_size = (size_t)y; f.chroma_size = (size_t)chroma; f.payload_size = (size_t)payload;
    *out = f; return 0;
}

/* Open only a single leaf in the owned private frame directory. openat and
 * O_NOFOLLOW also reject substituted directories, symlinks and special files. */
static FILE *ntv_video_open(const char *path, NtvVideoFrame *out) {
    const char *root = getenv("NETFLIX_TV_FRAME_DIR");
    if (!root) root = getenv("NETFLIX_TV_RUNTIME_DIR");
    if (!root || root[0] != '/' || !path || !out) return NULL;
    size_t n = strlen(root);
    if (strncmp(path, root, n) || path[n] != '/' || !path[n + 1]) return NULL;
    const char *leaf = path + n + 1;
    if (strchr(leaf, '/') || !strcmp(leaf, ".") || !strcmp(leaf, "..")) return NULL;
    int directory = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (directory < 0) return NULL;
    struct stat ds, st;
    if (fstat(directory, &ds) || !S_ISDIR(ds.st_mode) || ds.st_uid != getuid() || (ds.st_mode & 0077)) {
        close(directory); return NULL;
    }
    int fd = openat(directory, leaf, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    close(directory);
    if (fd < 0) return NULL;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_uid != getuid() ||
        (st.st_mode & 0077) || st.st_nlink != 1 || st.st_size < 12 ||
        (uint64_t)st.st_size > NTV_VIDEO_MAX_PAYLOAD + 24u) {
        close(fd); return NULL;
    }
    unsigned char header[24];
    ssize_t got = pread(fd, header, sizeof header, 0);
    if (got < 0 || ntv_video_layout(header, (size_t)got, (uint64_t)st.st_size, out) ||
        lseek(fd, (off_t)out->header_size, SEEK_SET) < 0) { close(fd); return NULL; }
    FILE *f = fdopen(fd, "rb"); if (!f) close(fd); return f;
}

#endif
