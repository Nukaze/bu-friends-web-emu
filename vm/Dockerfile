# Build context = repo root:  docker build -f vm/Dockerfile --platform linux/386 .
# Stage 1: stub libgbm.so.1. Alpine's real libgbm NEEDs libgallium -> 160 MiB libLLVM (>25 MiB Pages limit).
# modesetting_drv.so needs the gbm_* symbols at load time but never calls them (glamor is off), so a no-op stub works.
FROM docker.io/i386/alpine:3.21.0 AS gbmstub
RUN apk add --no-cache gcc musl-dev mesa-gbm binutils
RUN nm -D --defined-only /usr/lib/libgbm.so.1 | awk '$2=="T" && $3 ~ /^gbm_/ {print "void *" $3 "(void){return 0;}"}' > /stub.c &&     wc -l /stub.c && gcc -shared -fPIC -Wl,-soname,libgbm.so.1 -o /libgbm.so.1 /stub.c

FROM docker.io/i386/alpine:3.21.0

ENV KERNEL=virt

RUN apk add openrc alpine-base agetty alpine-conf linux-$KERNEL linux-firmware-none \
    xorg-server xinit xauth xf86-video-fbdev xf86-input-evdev xf86-video-vesa \
    font-misc-misc fontconfig font-noto font-noto-thai twm \
    python3 python3-tkinter py3-pillow py3-dateutil

RUN sed -i 's/getty 38400 tty1/agetty --autologin root tty1 linux/' /etc/inittab
RUN echo 'ttyS0::respawn:/sbin/agetty --autologin root -s ttyS0 115200 vt100' >> /etc/inittab
RUN echo "root:" | chpasswd
RUN setup-hostname localhost

RUN for i in devfs dmesg mdev hwdrivers; do rc-update add $i sysinit; done
RUN for i in hwclock modules sysctl hostname syslog bootmisc; do rc-update add $i boot; done
RUN rc-update add killprocs shutdown

# Overlay: xorg.conf, modules, .profile, start-app.sh, .twmrc
COPY vm/rootfs/ /
COPY vm/fonts/30-bufriends-leelawadee.conf /etc/fonts/conf.d/30-bufriends-leelawadee.conf
COPY vm/sitecustomize.py /tmp/sitecustomize.py
RUN SP=$(python3 -c 'import site;print(site.getsitepackages()[0])') && \
    cp /tmp/sitecustomize.py "$SP/sitecustomize.py" && rm /tmp/sitecustomize.py && \
    chmod +x /root/start-app.sh

# The app, verbatim (no SOURCE.md)
COPY app/BUFriends.py /root/app/BUFriends.py
COPY app/assets/ /root/app/assets/
COPY app/database/ /root/app/database/

# Strip heavy unused mesa/LLVM (glx/dri disabled in xorg.conf; modesetting uses ShadowFB)
RUN rm -rf /usr/lib/libLLVM* /usr/lib/libgallium* /usr/lib/gallium-pipe /usr/lib/dri /usr/lib/gbm /usr/lib/llvm* /usr/lib/libgbm* \
    /usr/lib/libEGL* /usr/lib/libGLES* /usr/lib/libGL.so* /usr/lib/libglapi* /usr/lib/libOSMesa* \
    /usr/lib/libxatracker* /usr/lib/libvulkan* /usr/lib/libclang* /usr/lib/libOpenCL* \
    /usr/share/vulkan /usr/share/glvnd /usr/share/drirc.d
COPY --from=gbmstub /libgbm.so.1 /usr/lib/libgbm.so.1

# Strip Python extras, docs, man, locales, apk cache, unused font weights
RUN PYD=$(ls -d /usr/lib/python3.*) && \
    rm -rf $PYD/test $PYD/idlelib $PYD/ensurepip $PYD/lib2to3 $PYD/turtledemo $PYD/tkinter/test && \
    find $PYD -type d \( -name test -o -name tests \) -prune -exec rm -rf {} + ; \
    rm -rf /usr/share/man /usr/share/doc /usr/share/info /usr/share/locale /usr/share/gtk-doc /usr/share/licenses /var/cache/apk/* \
    /usr/share/fonts/noto/*Italic* /usr/share/fonts/noto/NotoSans-Condensed* /usr/share/fonts/noto/NotoSans-Extra* \
    /usr/share/fonts/noto/NotoSans-Semi* /usr/share/fonts/noto/NotoSans-Thin* /usr/share/fonts/noto/NotoSans-Light* \
    /usr/share/fonts/noto/NotoSans-Black* /usr/share/fonts/noto/NotoSans-Display*; \
    true

# Precompile stdlib + app support modules (BUFriends.py itself stays untouched), refresh font cache
RUN python3 -m compileall -q /usr/lib/python3.* /root/app/assets >/dev/null; fc-cache -f; true

# Build-time sanity: shims import and Xorg + modesetting still resolve all libraries
RUN python3 -c "import sitecustomize, PIL.Image, tkinter, dateutil, sqlite3" && \
    ! (ldd /usr/libexec/Xorg /usr/lib/xorg/modules/drivers/modesetting_drv.so 2>&1 | grep -i "not found\|Error relocating")

RUN mkinitfs -F "base virtio 9p" $(cat /usr/share/kernel/$KERNEL/kernel.release)
