//go:build windows

package main

import (
 "fmt"
 "os"
 "os/exec"
 "path/filepath"
)

func main() {
 exe, err := os.Executable()
 if err != nil { fmt.Fprintln(os.Stderr,err); os.Exit(1) }
 root := filepath.Dir(exe)
 args := append([]string{filepath.Join(root,"resources","app.asar","mcp","index.mjs")},os.Args[1:]...)
 cmd:=exec.Command(filepath.Join(root,"Beanpod.exe"),args...)
 cmd.Env=append(os.Environ(),"ELECTRON_RUN_AS_NODE=1")
 cmd.Stdin,cmd.Stdout,cmd.Stderr=os.Stdin,os.Stdout,os.Stderr
 if err=cmd.Run();err!=nil{if e,ok:=err.(*exec.ExitError);ok{os.Exit(e.ExitCode())};fmt.Fprintln(os.Stderr,err);os.Exit(1)}
}
