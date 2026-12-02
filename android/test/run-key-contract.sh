#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT HUP INT TERM
javac --release 17 -d "$temporary" \
    "$root/app/src/main/java/io/github/slaveitgr/netflixtv/KeyContract.java" \
    "$root/test/KeyContractTest.java"
java -cp "$temporary" io.github.slaveitgr.netflixtv.KeyContractTest
