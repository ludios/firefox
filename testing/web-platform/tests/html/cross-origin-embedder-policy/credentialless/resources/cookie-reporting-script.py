def main(request, response):
    headers = [(b"Content-Type", b"text/javascript"), (b"Cache-Control", b"max-age=3600")]
    had_cookie = b"true" if b"cookie" in request.headers else b"false"
    return headers, b"window.requestHadCookie = %s;" % had_cookie
