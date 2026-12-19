#!/usr/bin/env bash
# Installer for this fork's releases. The release workflow publishes it as the `install` asset of every release, with
# __REPO__ replaced by the repository, and the updater (`opencode upgrade`) downloads it from the release it installs.
#
#   curl -fsSL https://github.com/<owner>/<repo>/releases/latest/download/install | bash
#   curl -fsSL https://github.com/<owner>/<repo>/releases/latest/download/install | bash -s -- --version 2.6.4-fork.1
set -euo pipefail

REPO="${OPENCODE_UPDATE_REPO:-__REPO__}"
APP=opencode
INSTALL_DIR="$HOME/.opencode/bin"

MUTED='\033[0;2m'
RED='\033[0;31m'
NC='\033[0m'

requested_version="${VERSION:-}"
no_modify_path=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      echo "Usage: install [--version <version>] [--no-modify-path]"
      exit 0
      ;;
    -v|--version)
      if [[ -z "${2:-}" ]]; then
        echo -e "${RED}Error: --version requires a version argument${NC}" >&2
        exit 1
      fi
      requested_version="$2"
      shift 2
      ;;
    --no-modify-path)
      no_modify_path=true
      shift
      ;;
    *)
      echo "Warning: unknown option '$1'" >&2
      shift
      ;;
  esac
done

raw_os=$(uname -s)
case "$raw_os" in
  Darwin*) os="darwin" ;;
  Linux*) os="linux" ;;
  MINGW*|MSYS*|CYGWIN*) os="windows" ;;
  *) echo -e "${RED}Unsupported OS: $raw_os${NC}" >&2; exit 1 ;;
esac

arch=$(uname -m)
case "$arch" in
  aarch64|arm64) arch="arm64" ;;
  x86_64|amd64) arch="x64" ;;
  *) echo -e "${RED}Unsupported architecture: $arch${NC}" >&2; exit 1 ;;
esac

# An x64 shell on an Apple Silicon Mac (Rosetta) still wants the native build.
if [ "$os" = "darwin" ] && [ "$arch" = "x64" ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
  arch="arm64"
fi
# Git Bash on Windows ARM64 runs as emulated x64.
if [ "$os" = "windows" ] && [ "$arch" = "x64" ]; then
  if [[ "$raw_os" == *-ARM64 || "${PROCESSOR_IDENTIFIER:-}" == ARM* ]]; then
    arch="arm64"
  fi
fi

is_musl=false
if [ "$os" = "linux" ]; then
  if [ -f /etc/alpine-release ]; then is_musl=true; fi
  if command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; then is_musl=true; fi
fi

# Bun, which runs OpenCode, needs AVX2 for the regular x64 build; older CPUs get the baseline build.
needs_baseline=false
if [ "$arch" = "x64" ]; then
  if [ "$os" = "linux" ] && ! grep -qwi avx2 /proc/cpuinfo 2>/dev/null; then needs_baseline=true; fi
  if [ "$os" = "darwin" ] && [ "$(sysctl -n hw.optional.avx2_0 2>/dev/null || echo 0)" != "1" ]; then needs_baseline=true; fi
fi

target="$os-$arch"
if [ "$needs_baseline" = "true" ]; then target="$target-baseline"; fi
if [ "$is_musl" = "true" ]; then target="$target-musl"; fi

if ! command -v tar >/dev/null 2>&1; then
  echo -e "${RED}Error: 'tar' is required but not installed.${NC}" >&2
  exit 1
fi

if [ -z "$requested_version" ]; then
  latest=$(curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases/latest" || true)
  requested_version=$(echo "$latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)
  if [ -z "$requested_version" ]; then
    echo -e "${RED}Failed to find the latest release of $REPO${NC}" >&2
    exit 1
  fi
fi
version="${requested_version#v}"

filename="opencode-cli-$target-$version.tgz"
url="https://github.com/$REPO/releases/download/v$version/$filename"

binary_name="$APP"
if [ "$os" = "windows" ]; then binary_name="$APP.exe"; fi

tmp_dir="${TMPDIR:-/tmp}/opencode_install_$$"
mkdir -p "$tmp_dir" "$INSTALL_DIR"
trap 'rm -rf "$tmp_dir"' EXIT

echo -e "${MUTED}Installing${NC} $APP ${MUTED}version${NC} $version ${MUTED}($target) from${NC} $REPO"
# Redirect in bash instead of passing -o to curl so confined builds (e.g. snap) don't need host /tmp access.
if ! curl -fL --connect-timeout 10 -# "$url" > "$tmp_dir/$filename"; then
  echo -e "${RED}Error: $filename is not part of release v$version of $REPO${NC}" >&2
  exit 1
fi
tar -xzf "$tmp_dir/$filename" -C "$tmp_dir"
mv "$tmp_dir/package/bin/$binary_name" "$INSTALL_DIR/$binary_name"
chmod 755 "$INSTALL_DIR/$binary_name"

# Older launchers and docs still call it opencode2.
rm -f "$INSTALL_DIR/opencode2" "$INSTALL_DIR/opencode2.exe" "$INSTALL_DIR/opencode2.cmd"
if [ "$os" = "windows" ]; then
  printf '@echo off\r\n"%%~dp0opencode.exe" %%*\r\nexit /b %%errorlevel%%\r\n' > "$INSTALL_DIR/opencode2.cmd"
else
  printf '#!/bin/sh\nexec "$(dirname "$0")/opencode" "$@"\n' > "$INSTALL_DIR/opencode2"
  chmod 755 "$INSTALL_DIR/opencode2"
fi

add_to_path() {
  local config_file=$1 command=$2
  if [[ -f $config_file ]] && grep -Fxq "$command" "$config_file"; then return; fi
  if [[ -w $config_file || ( ! -e $config_file && -w $(dirname "$config_file") ) ]]; then
    printf '\n# opencode\n%s\n' "$command" >> "$config_file"
    echo -e "${MUTED}Added${NC} $APP ${MUTED}to \$PATH in${NC} $config_file"
  else
    echo "Add this to $config_file (or similar): $command"
  fi
}

if [[ "$no_modify_path" != "true" && ":$PATH:" != *":$INSTALL_DIR:"* ]]; then
  XDG_CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
  case "$(basename "${SHELL:-sh}")" in
    fish) add_to_path "$HOME/.config/fish/config.fish" "fish_add_path $INSTALL_DIR" ;;
    zsh) add_to_path "${ZDOTDIR:-$HOME}/.zshrc" "export PATH=$INSTALL_DIR:\$PATH" ;;
    bash) add_to_path "$HOME/.bashrc" "export PATH=$INSTALL_DIR:\$PATH" ;;
    *) echo "Add $INSTALL_DIR to your PATH." ;;
  esac
fi

if [ "${GITHUB_ACTIONS-}" = "true" ]; then echo "$INSTALL_DIR" >> "$GITHUB_PATH"; fi

echo -e "${MUTED}Installed.${NC} Run: $APP"
