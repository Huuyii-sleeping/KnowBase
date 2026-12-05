#!/bin/sh
set -eu
export LC_ALL=C

directory=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
set --
previous=''
for migration in "$directory"/migrations/*.sql; do
  name=${migration##*/}
  case "$name" in
    [0-9][0-9][0-9]_*.sql) ;;
    *) printf 'Invalid migration filename: %s\n' "$name" >&2; exit 1 ;;
  esac
  version=${name%%_*}
  if [ "$version" = "$previous" ]; then
    printf 'Duplicate PostgreSQL migration version: %s\n' "$version" >&2
    exit 1
  fi
  previous=$version
  # M1's shadow ledger belongs to opt-in vector experiments.
  [ "$name" != '011_vector_shadow.sql' ] || continue
  set -- "$@" -f "$migration"
done

: "${PGDATABASE:?Set PGDATABASE to the deployment database}"
exec psql -X -v ON_ERROR_STOP=1 --single-transaction -w "$@"
