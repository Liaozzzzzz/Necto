SHELL := /bin/bash

VERSION := $(shell sed -n 's/^const Version = "\([^"]*\)".*/\1/p' core/version/version.go | head -n 1)
OUT ?= dist/necto-$(VERSION)
BUILD := ./scripts/build-release.sh
DEBUG_OUT ?= dist/necto-wireless-debug
NECTO_METRO_HOST ?=
DEBUG_BUILD := ./scripts/build-android-debug.sh

.PHONY: all release windows macos android android-debug nas docker clean help
.NOTPARALLEL:

# `make` 默认构建四个端，全部产物平铺到 dist/necto-<version>/。
all: release
release:
	$(BUILD) --targets all --out "$(OUT)"

windows:
	$(BUILD) --targets windows --out "$(OUT)"

macos:
	$(BUILD) --targets macos --out "$(OUT)"

android:
	$(BUILD) --targets android --out "$(OUT)"

android-debug:
	$(DEBUG_BUILD) --host "$(NECTO_METRO_HOST)" --out "$(DEBUG_OUT)"

nas:
	$(BUILD) --targets nas,docker --out "$(OUT)"

docker:
	$(BUILD) --targets docker --out "$(OUT)"

clean:
	rm -rf -- "$(OUT)" "$(DEBUG_OUT)"

help:
	@printf '%s\n' \
		'用法:' \
		'  make                  构建四端（Windows、macOS、Android、服务器；含服务器 Docker 镜像）' \
		'  make windows         仅构建 Windows 桌面 zip' \
		'  make macos           仅构建 macOS 桌面 zip（只能在 macOS 上执行）' \
		'  make android         仅构建 Android 通用 APK' \
		'  make android-debug   构建无线调试 APK（默认连接本机局域网 IP 的 Metro）' \
		'  make nas             构建服务器包（linux/amd64 + arm64）与 Docker 镜像' \
		'  make docker           仅构建服务器 Docker 镜像 tar（linux/amd64 + arm64）' \
		'  make clean           删除 $(OUT) 与 $(DEBUG_OUT)' \
		'' \
		'变量:' \
		'  OUT=目录             自定义产物目录（默认 dist/necto-$(VERSION)）' \
		'  DEBUG_OUT=目录       调试 APK 产物目录（默认 dist/necto-wireless-debug）' \
		'  NECTO_METRO_HOST=地址 调试 APK 的默认 Metro 地址（默认自动取本机 IP:8081）' \
		'  NECTO_MACOS_ARCH=... macOS 桌面架构（默认本机架构：arm64 或 amd64）'
