//go:build windows

package config

import "golang.org/x/sys/windows"

func systemDownloadDir() (string, error) {
	return windows.KnownFolderPath(windows.FOLDERID_Downloads, windows.KF_FLAG_DEFAULT)
}
