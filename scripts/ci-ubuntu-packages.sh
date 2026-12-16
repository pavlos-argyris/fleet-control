#!/usr/bin/env bash
set -euo pipefail
# Use only the official signed Ubuntu sources for these CI packages. Other
# package feeds preinstalled on the runner can be unavailable independently.
[[ "${GITHUB_ACTIONS:-}" == "true" ]] || { echo 'This setup is only for an ephemeral GitHub Actions runner.' >&2; exit 1; }
. /etc/os-release
[[ "${ID:-}" == "ubuntu" && "${VERSION_CODENAME:-}" =~ ^[a-z]+$ ]] || { echo 'Expected an Ubuntu CI runner.' >&2; exit 1; }
fleet_missing_packages=()
for fleet_package in "$@"; do
  if [[ "$(dpkg-query -W -f='${Status}' "$fleet_package" 2>/dev/null)" != 'install ok installed' ]]; then
    fleet_missing_packages+=("$fleet_package")
  fi
done
if ((${#fleet_missing_packages[@]} == 0)); then
  echo 'Requested Ubuntu packages are already installed.'
  exit 0
fi
fleet_ci_sources="$(mktemp -t fleet-ubuntu.XXXXXX.list)"
trap 'rm -f -- "$fleet_ci_sources"' EXIT
chmod 644 "$fleet_ci_sources"
printf 'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu %s main restricted universe multiverse\n' \
  "$VERSION_CODENAME" "$VERSION_CODENAME-updates" >"$fleet_ci_sources"
printf 'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu %s-security main restricted universe multiverse\n' \
  "$VERSION_CODENAME" >>"$fleet_ci_sources"
for FLEET_CI_DOMAIN in archive.ubuntu.com security.ubuntu.com; do
  if ! timeout 5 getent ahostsv4 "$FLEET_CI_DOMAIN" >/dev/null; then
    # Scope recovery to these two public hosts. APT still verifies TLS and the Ubuntu archive signatures.
    python3 scripts/ci-ubuntu-dns.py "$FLEET_CI_DOMAIN" | sudo tee -a /etc/hosts >/dev/null
  fi
done
fleet_ci_apt=(-o "Dir::Etc::sourcelist=$fleet_ci_sources" -o Dir::Etc::sourceparts=- -o Acquire::Retries=3 -o Acquire::https::Timeout=30 -o Acquire::Languages=none)
if ! sudo apt-get "${fleet_ci_apt[@]}" update; then
  echo 'Ubuntu package indexes were unavailable. Retrying once.'
  sudo apt-get "${fleet_ci_apt[@]}" update
fi
sudo apt-get "${fleet_ci_apt[@]}" install -y "${fleet_missing_packages[@]}"
