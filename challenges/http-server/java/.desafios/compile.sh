#!/bin/sh
# Compile script usado pelo desafios/plataforma.
set -e

cd "$(dirname "$0")/.."
mvn -B package -Ddir=/tmp/desafios-build-http-server-java
