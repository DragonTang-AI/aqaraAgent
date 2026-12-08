#!/usr/bin/env python3
"""Upload a validated floor plan to AgentHub as three individual files."""

import argparse
import json
import os
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

from geometry import validate

DEFAULT_BASE_URL = "http://127.0.0.1:8000"
UPLOAD_ROUTE = "/builder/api/v1/resource/upload"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def upload(opener, endpoint, object_key, content_type, data):
    boundary = uuid4().hex
    _, filename = object_key.rsplit("/", 1)
    body = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="object_key"\r\n\r\n'
        f"{object_key}\r\n"
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n"
    ).encode("ascii") + data + f"\r\n--{boundary}--\r\n".encode("ascii")
    request = Request(
        endpoint,
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with opener.open(request, timeout=120) as response:
        result = json.load(response)
    if not isinstance(result, dict) or result.get("code") != "OK":
        code = str(result.get("code", "unknown"))[:80] if isinstance(result, dict) else "unknown"
        raise ValueError(f"AgentHub rejected the upload (code {code})")
    info = result.get("data")
    url = info.get("cdn_url") if isinstance(info, dict) else None
    parts = urlsplit(url) if isinstance(url, str) else None
    if not parts or parts.scheme != "https" or not parts.hostname or parts.username is not None:
        raise ValueError("AgentHub returned no valid HTTPS file link")
    return url


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path, help="editable floor-plan JSON")
    parser.add_argument("--svg", required=True, type=Path, help="rendered SVG")
    parser.add_argument("--html", required=True, type=Path, help="rendered HTML preview")
    args = parser.parse_args()

    links = {}
    errors = {}
    try:
        base_url = os.environ.get("AGENTHUB_BASE_URL", "").strip() or DEFAULT_BASE_URL
        base = urlsplit(base_url)
        if base.scheme not in ("http", "https") or not base.hostname or base.username is not None:
            raise ValueError("invalid AGENTHUB_BASE_URL")
        if base.query or base.fragment:
            raise ValueError("AGENTHUB_BASE_URL must have no query or fragment")
        plan_data = args.plan.read_bytes()
        validate(json.loads(plan_data))
        files = (
            ("json_url", "floorplan.json", "application/json", plan_data),
            ("svg_url", "floorplan.svg", "image/svg+xml", args.svg.read_bytes()),
            ("html_url", "preview.html", "text/html", args.html.read_bytes()),
        )
        for _, name, _, data in files:
            if not data:
                raise ValueError(f"{name} is empty")
    except (OSError, ValueError, OverflowError) as error:
        print(json.dumps({"links": links, "errors": {"input": str(error)}}, ensure_ascii=False))
        return 1

    opener = build_opener(NoRedirect())
    endpoint = base_url.rstrip("/") + UPLOAD_ROUTE
    directory = f"floorplan/{uuid4()}"
    for field, name, mime_type, data in files:
        try:
            links[field] = upload(opener, endpoint, f"{directory}/{name}", mime_type, data)
        except (URLError, OSError, ValueError) as error:
            errors[field] = str(error)
    print(json.dumps({"links": links, "errors": errors}, ensure_ascii=False))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
