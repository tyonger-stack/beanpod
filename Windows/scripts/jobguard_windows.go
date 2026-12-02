//go:build windows

package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"syscall"
	"unsafe"
)

var kernel = syscall.NewLazyDLL("kernel32.dll")

func run() (uint32, error) {
	if len(os.Args) < 3 {
		return 1, fmt.Errorf("expected parent PID and executable")
	}
	pid, err := strconv.ParseUint(os.Args[1], 10, 32)
	if err != nil {
		return 1, err
	}
	parent, err := syscall.OpenProcess(0x00100000, false, uint32(pid))
	if err != nil {
		return 1, err
	}
	defer syscall.CloseHandle(parent)
	job, _, err := kernel.NewProc("CreateJobObjectW").Call(0, 0)
	if job == 0 {
		return 1, err
	}
	defer syscall.CloseHandle(syscall.Handle(job))
	// x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION. Closing the last job handle
	// terminates the application and all descendants, including encoders.
	var limits [144]byte
	*(*uint32)(unsafe.Pointer(&limits[16])) = 0x2000
	ok, _, err := kernel.NewProc("SetInformationJobObject").Call(job, 9, uintptr(unsafe.Pointer(&limits[0])), uintptr(len(limits)))
	if ok == 0 {
		return 1, err
	}
	args := make([]string, 0, len(os.Args)-2)
	for _, s := range os.Args[2:] {
		args = append(args, syscall.EscapeArg(s))
	}
	command, err := syscall.UTF16PtrFromString(strings.Join(args, " "))
	if err != nil {
		return 1, err
	}
	exe, err := syscall.UTF16PtrFromString(os.Args[2])
	if err != nil {
		return 1, err
	}
	si := syscall.StartupInfo{Flags: 0x100, StdInput: syscall.Stdin, StdOutput: syscall.Stdout, StdErr: syscall.Stderr}
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi syscall.ProcessInformation
	err = syscall.CreateProcess(exe, command, nil, nil, true, 0x08000004, nil, nil, &si, &pi)
	if err != nil {
		return 1, err
	}
	defer syscall.CloseHandle(pi.Process)
	defer syscall.CloseHandle(pi.Thread)
	ok, _, err = kernel.NewProc("AssignProcessToJobObject").Call(job, uintptr(pi.Process))
	if ok == 0 {
		syscall.TerminateProcess(pi.Process, 1)
		return 1, err
	}
	resumed, _, err := kernel.NewProc("ResumeThread").Call(uintptr(pi.Thread))
	if uint32(resumed) == 0xffffffff {
		return 1, err
	}
	handles := []syscall.Handle{pi.Process, parent}
	wait, _, err := kernel.NewProc("WaitForMultipleObjects").Call(2, uintptr(unsafe.Pointer(&handles[0])), 0, 0xffffffff)
	if wait != 0 {
		return 1, fmt.Errorf("parent stopped or wait failed: %v", err)
	}
	var status uint32
	err = syscall.GetExitCodeProcess(pi.Process, &status)
	return status, err
}

func main() {
	status, err := run()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
	os.Exit(int(status))
}
