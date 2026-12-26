def main(request, response):
    """Serves an empty page for the first request with a `key`, redirects the
    second one to `location`, and answers the next ones with a 204. A request
    with `count` gets the number of requests that there were with this `key`."""
    headers = [(b"Content-Type", b"text/html"), (b"Cache-Control", b"no-store")]
    key = request.GET.first(b"key")
    stash = request.server.stash
    with stash.lock:
        count = stash.take(key) or 0
        if b"count" not in request.GET:
            count += 1
        stash.put(key, count)
    if b"count" in request.GET:
        return headers, str(count)
    if count == 1:
        return headers, b""
    if count == 2:
        return 302, headers + [(b"Location", request.GET.first(b"location"))], b""
    return 204, headers, b""
