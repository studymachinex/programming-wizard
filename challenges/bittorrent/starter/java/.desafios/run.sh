#!/bin/sh
# Run script usado pela plataforma.
set -e

exec java -jar /tmp/desafios-build-bittorrent-java/bittorrent.jar "$@"
