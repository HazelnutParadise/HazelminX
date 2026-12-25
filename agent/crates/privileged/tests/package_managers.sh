#!/bin/sh
# Runs the package tests in throwaway containers, a new one for each run:
# on every supported distribution, and the change again where systemd is,
# inside the sandbox of the executor's own service.
#
#   package_managers.sh <static test binary> [log directory]
set -eu
bin=$1
logs=${2:-$(mktemp -d)}
change=a_change_does_exactly_what_was_approved
read=the_host_package_manager_is_read_and_never_changed
source=a_source_is_trusted_with_its_own_key_alone

build() { # name, image, install command
  printf 'FROM %s\nRUN %s >/dev/null 2>&1\nSTOPSIGNAL SIGRTMIN+3\nCMD ["/sbin/init"]\n' "$2" "$3" |
    docker build -q -t "hzx-systemd-$1" - >/dev/null
}
build debian debian:13 "apt-get update && apt-get install -y systemd systemd-sysv dbus" &
build rocky rockylinux:9 "dnf -y install systemd dbus-broker" &
wait

plain() { # image, test
  docker run --rm -e HAZELMINX_DISPOSABLE_HOST=1 -v "$bin:/t:ro" "$1" /t --ignored --nocapture "$2"
}
unit() { # name, test
  c=$(docker run -d --rm --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
    -v "$bin:/t:ro" "hzx-systemd-$1")
  sleep 3
  code=0
  docker exec "$c" systemd-run --quiet --wait --pipe \
    -p UMask=0077 -p ProtectHome=yes -p ProtectKernelModules=yes -p PrivateTmp=yes \
    --setenv=HAZELMINX_DISPOSABLE_HOST=1 /t --ignored --nocapture "$2" || code=$?
  docker stop -t 3 "$c" >/dev/null
  return "$code"
}
one() { # log name, command
  name=$1
  shift
  if "$@" >"$logs/$name.log" 2>&1 && grep -q "^test result: ok. 1 passed" "$logs/$name.log"; then
    echo "ok      $name"
  else
    echo "FAILED  $name"
    tail -n 60 "$logs/$name.log"
    touch "$logs/failed"
  fi
}
rm -f "$logs/failed"
for image in debian:13 debian:12 ubuntu:24.04 fedora:42 rockylinux:9; do
  one "$image-change" plain "$image" "$change" &
done
one systemd-debian unit debian "$change" &
one systemd-rocky unit rocky "$change" &
wait
for image in debian:13 debian:12 ubuntu:24.04 fedora:42 rockylinux:9; do
  one "$image-read" plain "$image" "$read" &
done
wait
for image in debian:13 debian:12 ubuntu:24.04 fedora:42 rockylinux:9; do
  one "$image-source" plain "$image" "$source" &
done
one systemd-debian-source unit debian "$source" &
one systemd-rocky-source unit rocky "$source" &
wait
test ! -e "$logs/failed"
