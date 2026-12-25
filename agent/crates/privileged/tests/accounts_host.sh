#!/bin/sh
# Runs accounts_host.rs or ssh_host.rs, built as one static binary, with each distribution's
# own account tools and sudo, and again where systemd is, inside the sandbox
# of the executor's own service. All at the same time; every container is
# thrown away.
#
#   accounts_host.sh <static test binary> [log directory] [accounts|ssh]
set -eu
bin=$1
logs=${2:-$(mktemp -d)}
what=${3:-accounts}
apt="apt-get update && apt-get install -y systemd systemd-sysv dbus sudo cron openssh-server strace"
dnf="dnf -y install systemd dbus-broker sudo shadow-utils cronie openssh-server openssh-clients && ssh-keygen -A"
rm -f "$logs/$what"-*

build() { # name, image, install command
  printf 'FROM %s\nRUN export DEBIAN_FRONTEND=noninteractive; { %s; } >/dev/null 2>&1\nSTOPSIGNAL SIGRTMIN+3\nCMD ["/sbin/init"]\n' "$2" "$3" |
    docker build -q -t "hzx-accounts-$1" - >/dev/null
}
plain() { # name
  # One of them holds every new directory back for a moment, or nobody would
  # ever be quick enough to put another one in its place.
  slow=
  if [ "$what $1" = "ssh debian" ]; then
    slow="strace -f --seccomp-bpf -qq -o /dev/null -e trace=mkdirat -e inject=mkdirat:delay_exit=3000"
  fi
  docker run --rm --cap-add SYS_PTRACE --security-opt seccomp=unconfined \
    -e HAZELMINX_DISPOSABLE_HOST=1 -v "$bin:/t:ro" "hzx-accounts-$1" \
    sh -c "umask 022; exec $slow /t --ignored --nocapture"
}
sandbox() { # name
  c=$(docker run -d --rm --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
    -v "$bin:/t:ro" "hzx-accounts-$1")
  sleep 3
  code=0
  docker exec "$c" systemd-run --quiet --wait --pipe \
    -p UMask=0077 -p ProtectHome=yes -p ProtectKernelModules=yes -p PrivateTmp=yes \
    -p LockPersonality=yes -p SystemCallArchitectures=native \
    -p "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK" \
    --setenv=HAZELMINX_DISPOSABLE_HOST=1 /t --ignored --nocapture || code=$?
  docker stop -t 3 "$c" >/dev/null
  return "$code"
}
try() { # how, name
  log="$logs/$what-$1-$2.log"
  if "$@" >"$log" 2>&1 && grep -q "^test result: ok. 1 passed" "$log"; then
    echo "ok      $1: $(grep -E '^(ACCOUNTS|SSH) ok' "$log")"
  else
    echo "FAILED  $1 $2"
    tail -n 40 "$log"
    touch "$logs/$what-failed"
  fi
}
build debian debian:13 "$apt" &
build ubuntu ubuntu:24.04 "$apt" &
build ubuntu26 ubuntu:26.04 "$apt" &
build fedora fedora:42 "$dnf" &
build rocky rockylinux:9 "$dnf" &
wait
for name in debian ubuntu ubuntu26 fedora rocky; do
  try plain "$name" &
done
try sandbox debian &
try sandbox rocky &
wait
test ! -e "$logs/$what-failed"
