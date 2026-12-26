#!/bin/sh
# Copyright (c) 2024-2027 EVtivity. All rights reserved.
# SPDX-License-Identifier: BUSL-1.1

# One FTP user from the environment, then the server in the foreground.
set -eu
mkdir -p "$FTP_USER_HOME" /etc/pure-ftpd
chown ftpuser:ftpuser "$FTP_USER_HOME"
rm -f /etc/pure-ftpd/users /etc/pure-ftpd/users.pdb
printf '%s\n%s\n' "$FTP_USER_PASS" "$FTP_USER_PASS" |
  pure-pw useradd "$FTP_USER_NAME" -f /etc/pure-ftpd/users -F /etc/pure-ftpd/users.pdb -m \
    -u ftpuser -g ftpuser -d "$FTP_USER_HOME" > /dev/null
# -E: no anonymous login. -c, -C: at most 5 clients, 5 for one address. -p: passive ports.
exec pure-ftpd -l puredb:/etc/pure-ftpd/users.pdb -E -c 5 -C 5 -P "$PUBLICHOST" -p "$FTP_PASSIVE_PORTS"
