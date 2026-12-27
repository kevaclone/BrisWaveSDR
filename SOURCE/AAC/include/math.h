#pragma once
#define M_PI 3.14159265358979323846
double sin(double), cos(double), log(double), exp(double), pow(double, double), atan(double), atan2(double, double), log10(double), log2(double);
static inline double sqrt(double x) { return __builtin_sqrt(x); }
static inline double floor(double x) { return __builtin_floor(x); }
static inline double ceil(double x) { return __builtin_ceil(x); }
static inline double fabs(double x) { return __builtin_fabs(x); }
static inline float sinf(float x) { return (float)sin(x); }
static inline float cosf(float x) { return (float)cos(x); }
static inline float logf(float x) { return (float)log(x); }
static inline float expf(float x) { return (float)exp(x); }
static inline float powf(float x, float y) { return (float)pow(x, y); }
static inline float sqrtf(float x) { return __builtin_sqrtf(x); }
static inline float floorf(float x) { return __builtin_floorf(x); }
static inline float ceilf(float x) { return __builtin_ceilf(x); }
static inline float fabsf(float x) { return __builtin_fabsf(x); }
