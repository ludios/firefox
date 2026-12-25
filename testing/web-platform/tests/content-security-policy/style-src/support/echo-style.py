def main(request, response):
    headers = [(b"Content-Type", b"text/css"), (b"Cache-Control", b"max-age=3600")]
    return headers, request.GET[b"content"]
