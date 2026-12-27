/* Small libc plus the interface the DAB+ receiver calls. */
#include <stdlib.h>
#include <string.h>
#include "neaacdec.h"
extern unsigned char __heap_base;
typedef struct block { size_t size; int used; struct block *next; int pad; } block;
static block *first, *last;
static unsigned char *top;
void *malloc(size_t n) {
    n = (n + 15) & ~(size_t)15;
    for (block *b = first; b; b = b->next) if (!b->used && b->size >= n) { b->used = 1; return b + 1; }
    if (!top) top = (unsigned char *)(((size_t)&__heap_base + 15) & ~(size_t)15);
    size_t need = (size_t)top + sizeof(block) + n, have = __builtin_wasm_memory_size(0) * 65536u;
    if (need > have && __builtin_wasm_memory_grow(0, (need - have + 65535) / 65536) == (size_t)-1) return 0;
    block *b = (block *)top; top += sizeof(block) + n;
    b->size = n; b->used = 1; b->next = 0;
    if (last) last->next = b; else first = b;
    last = b;
    return b + 1;
}
void free(void *p) { if (p) ((block *)p - 1)->used = 0; }
void *calloc(size_t a, size_t b) { void *p = malloc(a * b); if (p) memset(p, 0, a * b); return p; }
void *realloc(void *p, size_t n) {
    void *q = malloc(n);
    if (p && q) { size_t o = ((block *)p - 1)->size; memcpy(q, p, o < n ? o : n); free(p); }
    return q;
}
void *memcpy(void *d, const void *s, size_t n) { unsigned char *a = d; const unsigned char *b = s; while (n--) *a++ = *b++; return d; }
void *memmove(void *d, const void *s, size_t n) { unsigned char *a = d; const unsigned char *b = s; if (a < b) while (n--) *a++ = *b++; else while (n--) a[n] = b[n]; return d; }
void *memset(void *d, int c, size_t n) { unsigned char *a = d; while (n--) *a++ = c; return d; }
int memcmp(const void *x, const void *y, size_t n) { const unsigned char *a = x, *b = y; for (; n--; a++, b++) if (*a != *b) return *a - *b; return 0; }
size_t strlen(const char *s) { size_t n = 0; while (s[n]) n++; return n; }
void abort(void) { __builtin_trap(); }
void exit(int c) { __builtin_trap(); }
void qsort(void *base, size_t n, size_t w, int (*cmp)(const void *, const void *)) {
    unsigned char *a = base;
    for (size_t i = 1; i < n; i++)
        for (size_t j = i; j && cmp(a + (j - 1) * w, a + j * w) > 0; j--)
            for (size_t k = 0; k < w; k++) { unsigned char t = a[(j - 1) * w + k]; a[(j - 1) * w + k] = a[j * w + k]; a[j * w + k] = t; }
}

static NeAACDecHandle dec;
static unsigned char in[16384], asc_buf[16];
static float *pcm;
static unsigned long rate;
static unsigned char chans;
unsigned char *aac_input(void) { return in; }
int aac_open(int asc_len) {
    if (dec) NeAACDecClose(dec);
    dec = NeAACDecOpen();
    NeAACDecConfigurationPtr c = NeAACDecGetCurrentConfiguration(dec);
    c->outputFormat = FAAD_FMT_FLOAT;
    c->dontUpSampleImplicitSBR = 0;
    NeAACDecSetConfiguration(dec, c);
    memcpy(asc_buf, in, asc_len);
    return NeAACDecInit2(dec, asc_buf, asc_len, &rate, &chans) == 0;
}
static NeAACDecFrameInfo info;
int aac_decode(int len) {
    pcm = NeAACDecDecode(dec, &info, in, len);
    return info.error ? -(int)info.error : (int)info.samples;
}
float *aac_pcm(void) { return pcm; }
int aac_rate(void) { return info.samplerate; }
int aac_channels(void) { return info.channels; }
