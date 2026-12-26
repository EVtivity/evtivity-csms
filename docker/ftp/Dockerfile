# Copyright (c) 2024-2027 EVtivity. All rights reserved.
# SPDX-License-Identifier: BUSL-1.1

# FTP test server for station log uploads (dev tools), for Intel and ARM processors.
FROM alpine:3.23
RUN apk add --no-cache pure-ftpd \
  && addgroup -g 1000 ftpuser \
  && adduser -D -H -u 1000 -G ftpuser -h /home/evtivity -s /sbin/nologin ftpuser
COPY --chmod=0755 entrypoint.sh /entrypoint.sh
EXPOSE 21
ENTRYPOINT ["/entrypoint.sh"]
