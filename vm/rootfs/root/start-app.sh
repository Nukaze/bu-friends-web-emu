#!/bin/sh
export DISPLAY=:0
export PYTHONUNBUFFERED=1
twm &
cd /root/app
while true; do
  python3 BUFriends.py >>/root/app.log 2>&1
  echo "app exited rc=$?" >>/root/app.log
  sleep 1
done
