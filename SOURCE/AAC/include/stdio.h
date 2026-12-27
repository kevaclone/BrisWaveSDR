#pragma once
#include <stddef.h>
typedef struct FILE FILE;
#define stderr ((FILE *)0)
#define stdout ((FILE *)0)
static inline int printf(const char *f, ...) { return 0; }
static inline int fprintf(FILE *s, const char *f, ...) { return 0; }
