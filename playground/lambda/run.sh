#!/bin/sh
set -eu
cd "${LAMBDA_TASK_ROOT:-$(dirname "$0")}"
exec "${JAVA_HOME:+$JAVA_HOME/bin/}java" -jar playground.jar "${AWS_LWA_PORT:-8080}"
