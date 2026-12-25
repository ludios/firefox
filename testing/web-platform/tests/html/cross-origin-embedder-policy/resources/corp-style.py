def main(request, response):
    headers = [(b"Content-Type", b"text/css"), (b"Cache-Control", b"max-age=3600")]
    if b"corp" in request.GET:
        headers.append((b"Cross-Origin-Resource-Policy", request.GET[b"corp"]))
    if b"import" in request.GET:
        return headers, b'@import "%s";' % request.GET[b"import"]
    return headers, b":root { --style-applied: yes; }"
