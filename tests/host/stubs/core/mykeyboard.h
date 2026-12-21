// Host stub for core/mykeyboard.h. check() returns true so that if the
// menu loop were ever entered on host it would exit immediately.
#pragma once
inline const int EscPress = 1;
inline bool check(int) { return true; }
