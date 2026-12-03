// Minimal JSON helpers for the configurator bridge: a bounded writer and a
// flat key lookup for the small command objects the web UI sends
// ({"cmd":"gpio","id":1,"state":"on"}). Not a general parser.
#pragma once
#include <Arduino.h>
#include <stdarg.h>
#include <string.h>
#include <stdlib.h>

// Finds "key": in a flat object. Returns a pointer to the value or nullptr.
inline const char* jsonFind(const char* js, const char* key) {
  if (!js) return nullptr;
  size_t kl = strlen(key);
  for (const char* p = strchr(js, '"'); p; p = strchr(p + 1, '"')) {
    if (!strncmp(p + 1, key, kl) && p[1 + kl] == '"') {
      const char* q = p + 2 + kl;
      while (*q == ' ') q++;
      if (*q != ':') continue;
      q++;
      while (*q == ' ') q++;
      return q;
    }
  }
  return nullptr;
}

inline bool jsonStr(const char* js, const char* key, char* out, size_t cap) {
  const char* v = jsonFind(js, key);
  if (!v || *v != '"' || !cap) return false;
  size_t n = 0;
  for (v++; *v && *v != '"' && n + 1 < cap; v++) {
    if (*v == '\\' && v[1]) v++;      // \" and \\ : take the escaped character
    out[n++] = *v;
  }
  out[n] = 0;
  return true;
}

inline bool jsonNum(const char* js, const char* key, long& out) {
  const char* v = jsonFind(js, key);
  if (!v) return false;
  if (*v == '"') v++;                    // "target":"3" also counts
  if (!(*v == '-' || (*v >= '0' && *v <= '9'))) return false;
  out = strtol(v, nullptr, 10);
  return true;
}

inline bool jsonFloat(const char* js, const char* key, float& out) {
  const char* v = jsonFind(js, key);
  if (!v) return false;
  if (*v == '"') v++;
  if (!(*v == '-' || *v == '.' || (*v >= '0' && *v <= '9'))) return false;
  out = strtof(v, nullptr);
  return true;
}

inline bool jsonBool(const char* js, const char* key, bool& out) {
  const char* v = jsonFind(js, key);
  if (!v) return false;
  if (!strncmp(v, "true", 4)) out = true;
  else if (!strncmp(v, "false", 5)) out = false;
  else return false;
  return true;
}

// Bounded JSON/text writer. Truncates rather than overflowing.
class JsonOut {
 public:
  JsonOut(char* buf, size_t cap) : b_(buf), cap_(cap) { b_[0] = 0; }
  JsonOut& raw(const char* s) { while (*s && n_ + 1 < cap_) b_[n_++] = *s++; b_[n_] = 0; return *this; }
  JsonOut& f(const char* fmt, ...) __attribute__((format(printf, 2, 3))) {
    if (n_ + 1 >= cap_) return *this;
    va_list ap;
    va_start(ap, fmt);
    int w = vsnprintf(b_ + n_, cap_ - n_, fmt, ap);
    va_end(ap);
    if (w > 0) n_ = (n_ + (size_t)w < cap_) ? n_ + w : cap_ - 1;
    return *this;
  }
  JsonOut& str(const char* s) {      // quoted, escaped
    raw("\"");
    for (; *s && n_ + 3 < cap_; s++) {
      char c = *s;
      if (c == '"' || c == '\\') { b_[n_++] = '\\'; b_[n_++] = c; }
      else if ((uint8_t)c < 0x20) b_[n_++] = ' ';
      else b_[n_++] = c;
    }
    b_[n_] = 0;
    return raw("\"");
  }
  JsonOut& key(const char* k) { comma(); str(k); return raw(":"); }
  JsonOut& open(char c) { comma(); char s[2] = {c, 0}; return raw(s); }
  JsonOut& close(char c) { char s[2] = {c, 0}; return raw(s); }
  // value helpers (call after key(), or inside an array)
  JsonOut& vstr(const char* s) { comma(); return str(s); }
  JsonOut& vnum(double v, int dp = 2) { comma(); return isfinite(v) ? f("%.*f", dp, v) : raw("null"); }
  JsonOut& vint(long v) { comma(); return f("%ld", v); }
  JsonOut& vbool(bool v) { comma(); return raw(v ? "true" : "false"); }
  JsonOut& vnull() { comma(); return raw("null"); }
  const char* c_str() const { return b_; }
  size_t size() const { return n_; }

 private:
  // Separator before a key or value, except right after '{', '[' or a key's ':'.
  void comma() {
    if (n_ && b_[n_ - 1] != '{' && b_[n_ - 1] != '[' && b_[n_ - 1] != ':') raw(",");
  }
  char* b_;
  size_t cap_, n_ = 0;
};
