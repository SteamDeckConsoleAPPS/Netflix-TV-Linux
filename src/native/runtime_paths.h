#ifndef NETFLIX_TV_RUNTIME_PATHS_H
#define NETFLIX_TV_RUNTIME_PATHS_H
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int ntv_runtime_path(char *out, size_t capacity, const char *leaf) {
    const char *root = getenv("NETFLIX_TV_RUNTIME_DIR");
    struct stat st;
    if (!root || root[0] != '/' || !leaf || !*leaf || strchr(leaf, '/') ||
        strcmp(leaf, ".") == 0 || strcmp(leaf, "..") == 0) {
        errno = EINVAL; return -1;
    }
    if (lstat(root, &st) || !S_ISDIR(st.st_mode) || st.st_uid != getuid() ||
        (st.st_mode & 0077) != 0) { errno = EACCES; return -1; }
    int n = snprintf(out, capacity, "%s/%s", root, leaf);
    if (n < 0 || (size_t)n >= capacity) { errno = ENAMETOOLONG; return -1; }
    return 0;
}

static FILE *ntv_private_file(const char *path) {
    int fd = open(path, O_WRONLY | O_CREAT | O_NOFOLLOW, 0600);
    if (fd < 0) return NULL;
    struct stat st;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_uid != getuid() ||
        st.st_nlink != 1 || fchmod(fd, 0600) || ftruncate(fd, 0)) {
        close(fd); errno = EACCES; return NULL;
    }
    FILE *f = fdopen(fd, "wb"); if (!f) close(fd); return f;
}
#endif
