#!/bin/sh
# Installs the Blood release this repository is written for into ~/.blood, for CI.
set -eu
version=0.0.25
sum=0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84
file="$(mktemp)"
curl -fsSL --retry 3 -o "$file" "https://github.com/anomalyco/blood/releases/download/v$version/blood-$version-linux-x86_64.tar.gz"
echo "$sum  $file" | sha256sum --check --quiet
mkdir -p "$HOME/.blood/bin"
tar -xzf "$file" -C "$HOME/.blood/bin"
"$HOME/.blood/bin/blood" --version
