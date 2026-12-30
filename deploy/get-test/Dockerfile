ARG BASE
FROM ${BASE}
ENV container=docker
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    systemd systemd-sysv dbus-user-session libpam-systemd ca-certificates curl git openssh-client \
    python3 python3-venv procps build-essential unzip xz-utils zstd libatomic1 libgomp1 \
    fonts-liberation libasound2t64 libatk-bridge2.0-0t64 libgbm1 libgtk-3-0t64 libnss3 libxkbcommon0 libvulkan1 && \
    useradd -m -s /bin/bash tester && mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/tester
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
