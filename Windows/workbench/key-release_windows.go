//go:build windows

package main

import (
 "fmt"
 "os"
 "syscall"
 "time"
)

func main() {
 if len(os.Args) != 2 { os.Exit(2) }
 keys := map[string][]uintptr{"F8": {119}, "F9": {120}, "F10": {121}, "CommandOrControl+Shift+Space": {17, 16, 32}}[os.Args[1]]
 if len(keys) == 0 { os.Exit(2) }
 state := syscall.NewLazyDLL("user32.dll").NewProc("GetAsyncKeyState")
 if err := state.Find(); err != nil { os.Exit(3) }
 deadline := time.Now().Add(5 * time.Minute)
 for time.Now().Before(deadline) {
  for _, key := range keys {
   value, _, _ := state.Call(key)
   if value & 0x8000 == 0 { fmt.Println("released"); return }
  }
  time.Sleep(15 * time.Millisecond)
 }
 os.Exit(4)
}
