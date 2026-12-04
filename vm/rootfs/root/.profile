if [ "$(tty)" = "/dev/tty1" ]; then
  exec xinit /root/start-app.sh -- /usr/bin/Xorg :0 vt1 -nolisten tcp -noreset -keeptty
fi
