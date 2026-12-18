#!/usr/bin/env bash
# install-mcp-publisher.sh, installs the official MCP Registry publisher CLI
# (github.com/modelcontextprotocol/registry) for
# .github/workflows/publish-mcp-registry.yml.
#
# The version and the SHA-256 of the Linux x86-64 archive are pinned here and
# nowhere else. The checksum is the one in that release's
# registry_<version>_checksums.txt, matched against a fresh download when it
# was pinned. To move to a newer release, update both values from the new
# release's checksums file. A download that does not match stops the job.
#
# Usage: bash scripts/install-mcp-publisher.sh <dest-dir>
set -euo pipefail

VERSION="1.8.37"
SHA256="b02fb3df0a3ae35a1ebcf66cf64f367890360ac7a143c8a2a597f541586be4e4"

dest="${1:?usage: install-mcp-publisher.sh <dest-dir>}"

if [ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]; then
  echo "install-mcp-publisher.sh: pinned for Linux x86-64, this is $(uname -s) $(uname -m)" >&2
  exit 1
fi

url="https://github.com/modelcontextprotocol/registry/releases/download/v${VERSION}/mcp-publisher_linux_amd64.tar.gz"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

curl -fsSL --retry 3 --proto '=https' --tlsv1.2 -o "$tmp/mcp-publisher.tar.gz" "$url"
echo "${SHA256}  ${tmp}/mcp-publisher.tar.gz" | sha256sum -c --strict -

mkdir -p "$dest"
tar -xzf "$tmp/mcp-publisher.tar.gz" -C "$dest" mcp-publisher
chmod 0755 "$dest/mcp-publisher"
"$dest/mcp-publisher" --version
