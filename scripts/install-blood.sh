#!/bin/sh
# Installs the Blood release this repository is written for into ~/.blood, for CI.
set -eu
version=0.0.24
sum=e17a873659d8efbc8b772a50fdfda5d4caa34918f03d69b7bbc519028aceda94
file="$(mktemp)"
curl -fsSL --retry 3 -o "$file" "https://github.com/anomalyco/blood/releases/download/v$version/blood-$version-linux-x86_64.tar.gz"
echo "$sum  $file" | sha256sum --check --quiet
mkdir -p "$HOME/.blood/bin"
tar -xzf "$file" -C "$HOME/.blood/bin"
"$HOME/.blood/bin/blood" --version
