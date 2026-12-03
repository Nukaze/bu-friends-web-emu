#!/bin/sh
export DISPLAY=:0
twm &
while true; do
  python3 /root/smoke_tk.py >>/root/smoke.out 2>&1
  sleep 1
done
