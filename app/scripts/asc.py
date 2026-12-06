#!/usr/bin/env python3
"""App Store Connect helper used by the iPhone build workflow.

  asc.py ensure-bundle <bundle_id> <name>   register the app ID with Apple if it isn't already
  asc.py app-id <bundle_id>                  print the App Store Connect app ID, or nothing

Reads ASC_KEY_ID, ASC_ISSUER_ID and the key file at ASC_KEY_PATH from the environment.
"""
import json, os, sys, time, urllib.request, urllib.error
import jwt  # PyJWT

API = "https://api.appstoreconnect.apple.com/v1"


def token():
    key = open(os.environ["ASC_KEY_PATH"]).read()
    now = int(time.time())
    return jwt.encode(
        {"iss": os.environ["ASC_ISSUER_ID"], "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"},
        key, algorithm="ES256", headers={"kid": os.environ["ASC_KEY_ID"], "typ": "JWT"})


def call(method, path, body=None):
    req = urllib.request.Request(API + path, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except Exception:
            return e.code, {}


def ensure_bundle(bundle_id, name):
    q = urllib.parse.quote(bundle_id)
    st, data = call("GET", f"/bundleIds?filter[identifier]={q}&limit=5")
    if st == 401:
        sys.exit("::error::Apple rejected the API key (401). Check ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8.")
    if st == 200 and any(d["attributes"]["identifier"] == bundle_id for d in data.get("data", [])):
        print(f"App ID {bundle_id} already registered.")
        return
    st, data = call("POST", "/bundleIds", {"data": {"type": "bundleIds", "attributes": {
        "identifier": bundle_id, "name": name, "platform": "IOS"}}})
    if st in (200, 201):
        print(f"Registered App ID {bundle_id}.")
    elif st == 409:
        print(f"App ID {bundle_id} already exists.")
    else:
        sys.exit(f"::error::Could not register the App ID ({st}): {json.dumps(data)[:400]}")


def app_id(bundle_id):
    q = urllib.parse.quote(bundle_id)
    st, data = call("GET", f"/apps?filter[bundleId]={q}&limit=1")
    if st == 200 and data.get("data"):
        print(data["data"][0]["id"])


if __name__ == "__main__":
    import urllib.parse
    cmd = sys.argv[1]
    if cmd == "ensure-bundle":
        ensure_bundle(sys.argv[2], sys.argv[3])
    elif cmd == "app-id":
        app_id(sys.argv[2])
    else:
        sys.exit("unknown command")
