#!/usr/bin/env bash
# Run in Google Cloud Shell: switches the app's database login to a limited MongoDB Atlas user (SEC-02).
# Asks for the user's password (hidden), signs in to the database to test it, and only if that works stores the
# connection string as a new MONGODB_URI version. Nothing goes live: the deploy pins the version it uses.
set -euo pipefail
P=cs-poc-0zqkvyxapah85tnxz2byzqa
export DB_HOST=worlddigital-ai.dfgex0b.mongodb.net DB_NAME=worlddigital_ai
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
echo "Preparing the login test (a few seconds)…"
python3 -m venv "$T/v" && "$T/v/bin/pip" install -q --disable-pip-version-check "pymongo==4.19.0" "dnspython==2.9.2"
cat > "$T/check.py" <<'PY'
import os, sys
from urllib.parse import quote_plus
from pymongo import MongoClient
from pymongo.errors import OperationFailure, PyMongoError
user, pw, name = os.environ["DB_USER"], os.environ["DB_PASS"], os.environ["DB_NAME"]
uri = f"mongodb+srv://{quote_plus(user)}:{quote_plus(pw)}@{os.environ['DB_HOST']}/?retryWrites=true&w=majority&appName=worlddigital-ai"
def stop(code, msg):
    print(msg, file=sys.stderr); raise SystemExit(code)
try:
    db = MongoClient(uri, serverSelectionTimeoutMS=15000)[name]
    roles = db.command("connectionStatus")["authInfo"]["authenticatedUserRoles"]
except OperationFailure:
    stop(2, f"✗ MongoDB refused this login: wrong password, or there is no database user named '{user}'.")
except PyMongoError as e:
    stop(3, f"✗ Could not reach the database ({type(e).__name__}).")
if any(r.get("db") != name for r in roles):
    stop(4, f"✗ '{user}' has rights beyond {name}: " + ", ".join(f"{r['role']}@{r['db']}" for r in roles)
         + f". In Atlas, edit the user so its only privilege is readWrite on {name}.")
try:
    db["health_check"].replace_one({"_id": "deploy"}, {"_id": "deploy"}, upsert=True)
    db["health_check"].find_one({"_id": "deploy"})
except OperationFailure:
    stop(5, f"✗ The login works but may not write to {name}. In Atlas, give '{user}' the privilege readWrite on {name}.")
print("✓ Login works and is limited to", name, file=sys.stderr)
sys.stdout.write(uri)
PY
read -rp "Database user name [worlddigital-api]: " DB_USER; DB_USER=${DB_USER:-worlddigital-api}; export DB_USER
for try in 1 2 3; do
  read -rsp "Password of $DB_USER (nothing shows while you paste), then Enter: " DB_PASS; echo
  # A pasted password often brings spaces or the <> of the Atlas example with it.
  DB_PASS=$(printf '%s' "$DB_PASS" | tr -d '\r\n\t ' | sed 's/^<//; s/>$//'); export DB_PASS
  if [ -z "$DB_PASS" ]; then echo "✗ Nothing was pasted."; continue; fi
  case "$DB_PASS" in mongodb*://*|http*://*) echo "✗ That is an address. Paste only the password."; continue;; esac
  code=0; "$T/v/bin/python" "$T/check.py" > "$T/uri" || code=$?
  if [ "$code" = 0 ]; then
    v=$(gcloud secrets versions add MONGODB_URI --data-file="$T/uri" --project="$P" --format='value(name)')
    echo; echo "Saved. Send Claude this line:   MONGODB_URI version ${v##*/}"; exit 0
  fi
  [ "$code" = 2 ] || exit 1
done
echo "Nothing was saved. To set a new password: Atlas > Database Access > $DB_USER > Edit > Edit Password > Update User,"
echo "wait a minute, then run this script again."
exit 1
