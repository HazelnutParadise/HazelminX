#!/bin/sh
# Runs the end-to-end test of this package in a throwaway systemd container:
# it needs a host whose accounts and sudo settings are nobody else's.
#
#   interop.sh <agent binary> <privileged binary>     (from core/)
set -eu
agent=$(realpath "$1")
privileged=$(realpath "$2")
bin=$(mktemp -d)/t
CGO_ENABLED=0 GOOS=linux go test -c -o "$bin" ./internal/hostaccounts
docker build -q -t hzx-accounts-interop - >/dev/null <<'IMAGE'
FROM debian:13
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y systemd systemd-sysv dbus sudo cron
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
IMAGE
c=$(docker run -d --rm --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  -v "$bin:/t:ro" -v "$agent:/agent:ro" -v "$privileged:/privileged:ro" hzx-accounts-interop)
trap 'docker stop -t 3 "$c" >/dev/null' EXIT
sleep 3
docker exec -e HAZELMINX_DISPOSABLE_HOST=1 -e HAZELMINX_AGENT_BIN=/agent \
  -e HAZELMINX_PRIVILEGED_BIN=/privileged "$c" \
  sh -c 'umask 022; cd /tmp && exec /t -test.v -test.run Interop -test.timeout 5m' | tee "$bin.log"
# A test that skipped itself has shown nothing.
grep -q '^--- PASS: TestInteropAccountsOnARealHost' "$bin.log"
