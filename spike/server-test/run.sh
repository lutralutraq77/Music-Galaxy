#!/bin/sh
# Plays 200 songs from this computer, in Docker, to see whether YouTube allows it. Keeps no music.
set -eu
cd "$(dirname "$0")/../.."
echo "Computer: $(uname -m), $(nproc) cores, Docker $(docker version --format '{{.Server.Version}}')"
docker build -q -t engine-server-test -f spike/server-test/Dockerfile .
docker run --rm engine-server-test "$@"
echo
echo "Done. To clean up: docker rmi engine-server-test"
