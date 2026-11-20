#!/bin/sh
# Run script usado pelo desafios/plataforma.
set -e

exec java -jar /tmp/desafios-build-http-server-java/http-server.jar "$@"
