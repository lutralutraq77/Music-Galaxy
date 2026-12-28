#!/bin/sh
# Runs inside the container: the song test, and why songs didn't play, without addresses.
for list in songs songs-known; do
  echo; echo "== $list.txt"
  song-test --no-rustypipe --save "/tmp/$list.tsv" "$@" "/songs/$list.txt"
  echo "Songs that didn't play:"
  awk -F '\t' '$2 == "no" { print "- " $5 ": " $4 }' "/tmp/$list.tsv" | cut -c 1-300 |
    sed -E 's#https?://[^ ;)]*#(address)#g; s#([0-9]{1,3}\.){3}[0-9]{1,3}#(address)#g'
done
