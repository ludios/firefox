def main(request, response):
    """Serves an empty page for the first request with a `key`, and redirects to
    `location` after that."""
    headers = [(b"Content-Type", b"text/html"), (b"Cache-Control", b"no-store")]
    key = request.GET.first(b"key")
    if request.server.stash.take(key) is None:
        request.server.stash.put(key, True)
        return headers, b""
    return 302, headers + [(b"Location", request.GET.first(b"location"))], b""
