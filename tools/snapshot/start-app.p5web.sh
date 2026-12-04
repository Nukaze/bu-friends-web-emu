#!/bin/sh
export DISPLAY=:0
export PYTHONUNBUFFERED=1
twm &

# Periodic flush so the web wrapper's read_file() sees committed DB pages.
( while :; do sync; sleep 10; done ) &

# Restore handshake with the web wrapper (see web/README-web.md):
# the page writes the saved DB/session files into the 9p fs, then creates
# /tmp/restore.done. Wait for it before starting the app.
# Normal boot: the file exists before the VM runs, so this returns at once.
# Snapshot build: create /etc/bufriends-snapshot-wait so the guest waits here
# (effectively forever) while the snapshot is taken.
WAIT_RESTORE_SECS=5
[ -f /etc/bufriends-snapshot-wait ] && WAIT_RESTORE_SECS=86400
i=0
while [ ! -e /tmp/restore.done ] && [ "$i" -lt "$((WAIT_RESTORE_SECS * 10))" ]; do
  sleep 0.1
  i=$((i + 1))
done
echo "restore handshake: $(cat /tmp/restore.done 2>/dev/null || echo timeout)" >>/root/app.log

echo BUFRIENDS-STARTING >/dev/ttyS0 2>/dev/null
cd /root/app
while true; do
  python3 BUFriends.py >>/root/app.log 2>&1
  echo "app exited rc=$?" >>/root/app.log
  sleep 1
done
