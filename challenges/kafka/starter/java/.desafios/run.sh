#!/bin/sh
# Run script usado pela plataforma.
set -e

exec java -jar /tmp/desafios-build-kafka-java/kafka.jar "$@"
