FROM docker.io/i386/alpine:3.21.0

ENV KERNEL=virt

RUN apk add openrc alpine-base agetty alpine-conf linux-$KERNEL linux-firmware-none \
    xorg-server xinit xauth xf86-video-fbdev xf86-input-evdev xf86-video-vesa \
    font-misc-misc fontconfig font-noto-thai python3 python3-tkinter twm

RUN sed -i 's/getty 38400 tty1/agetty --autologin root tty1 linux/' /etc/inittab
RUN echo 'ttyS0::respawn:/sbin/agetty --autologin root -s ttyS0 115200 vt100' >> /etc/inittab
RUN echo "root:" | chpasswd
RUN setup-hostname localhost

RUN for i in devfs dmesg mdev hwdrivers; do rc-update add $i sysinit; done
RUN for i in hwclock modules sysctl hostname syslog bootmisc; do rc-update add $i boot; done
RUN rc-update add killprocs shutdown

RUN printf 'evdev\npsmouse\nbochs\n' > /etc/modules

COPY xorg.conf /etc/X11/xorg.conf
COPY profile /root/.profile
COPY start-test.sh /root/start-test.sh
COPY smoke_tk.py /root/smoke_tk.py
RUN chmod +x /root/start-test.sh

RUN mkinitfs -F "base virtio 9p" $(cat /usr/share/kernel/$KERNEL/kernel.release)
