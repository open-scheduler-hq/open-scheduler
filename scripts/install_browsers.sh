#!/usr/bin/env bash
# Installs Playwright's browsers and the Ubuntu packages they need, in CI; run in js/e2e:
#   ../../scripts/install_browsers.sh <browser>...
#
# It takes half a minute as a rule, but some of GitHub's machines get the packages at 25 kB/s from the mirror they are
# set to, and a job then waited its whole time for them. So each step is stopped after four minutes and tried twice more,
# the packages from Ubuntu's own address; apt goes on with what it has.
set -euo pipefail
[[ $# -gt 0 ]] || { echo "usage: install_browsers.sh <browser>..." >&2; exit 2; }
playwright="$PWD/node_modules/.bin/playwright"
apt="${APT_DIR:-/etc/apt}"

another_mirror() {
  echo "Again, from archive.ubuntu.com"
  sudo find "$apt" -type f \( -name '*.list' -o -name '*.sources' -o -name 'apt-mirrors.txt' \) \
    -exec sed -i.before 's#//azure\.archive\.ubuntu\.com#//archive.ubuntu.com#g' {} +
  sudo dpkg --configure -a # if it was stopped while it unpacked
}

# As root from the start: `timeout` can't stop what `sudo` started further down.
for try in 1 2 3; do
  sudo timeout --kill-after=10 240 env "PATH=$PATH" "$playwright" install-deps "$@" && break
  [[ $try -lt 3 ]] || exit 1
  [[ $try -gt 1 ]] || another_mirror
done
for try in 1 2 3; do
  timeout --kill-after=10 240 "$playwright" install "$@" && break
  [[ $try -lt 3 ]] || exit 1
  echo "Again"
done
