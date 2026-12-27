#pragma once
#include <stddef.h>
void *malloc(size_t); void free(void *); void *realloc(void *, size_t); void *calloc(size_t, size_t);
static inline int abs(int v) { return v < 0 ? -v : v; }
static inline long labs(long v) { return v < 0 ? -v : v; }
void abort(void); void exit(int);
void qsort(void *, size_t, size_t, int (*)(const void *, const void *));
