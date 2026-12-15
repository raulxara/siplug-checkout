#!/bin/sh
# Run from the repository root. Do not print file contents or secret values.
set -eu
cd "$(git rev-parse --show-toplevel)"
files=$(git ls-files)
if printf '%s\n' "$files" | grep -Ev '(^|/)\.env\.example$' | grep -Eq '(^|/)(\.env($|\.)|\.docker/mysql/|auth\.json$)|\.private\.env$|(\.key|\.pem|\.p12|\.pfx|\.dump|\.sqlite3?|\.sql\.gz)$|^[^/]+\.sql$'; then
  echo "Bloqueado. Há arquivos sensíveis no índice do Git." >&2
  exit 1
fi
if grep -Eq '^[[:space:]]*(- )?(DB_PASSWORD|MYSQL_ROOT_PASSWORD|MYSQL_PASSWORD|MINIO_ROOT_PASSWORD)(:|=)[[:space:]]*[^$[:space:]]' docker-compose.yml; then
  echo "Bloqueado. Verifique as credenciais no Compose." >&2
  exit 1
fi
if git grep --cached -qiE '(_auth|password|token|secret|keyfile|certfile|https?://[^/ ]+@)' -- '.npmrc' '*/.npmrc'; then
  echo "Bloqueado. Verifique a configuração de autenticação npm." >&2
  exit 1
fi
echo "Índice e Compose verificados por nome e formato."
if [ "$#" -gt 0 ] && [ "$1" = "--files-only" ]; then exit 0; fi
if [ -f package-lock.json ]; then
  npm audit --omit=dev --ignore-scripts
else
  cd src
  composer --no-plugins --no-scripts audit --locked --no-dev
fi
