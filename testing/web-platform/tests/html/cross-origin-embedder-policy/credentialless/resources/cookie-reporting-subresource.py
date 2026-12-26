def main(request, response):
    """Serves a cacheable script, style or image, as `type` says, which tells
    whether the request had a cookie."""
    had_cookie = b"cookie" in request.headers
    content_type, body = {
        b"script": (b"text/javascript",
                    b"window.requestHadCookie = %s;" % (b"true" if had_cookie else b"false")),
        b"style": (b"text/css",
                   b":root { --request-had-cookie: %s; }" % (b"true" if had_cookie else b"false")),
        b"image": (b"image/svg+xml",
                   b'<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="1"/>' %
                   (2 if had_cookie else 1)),
    }[request.GET.first(b"type")]
    return [(b"Content-Type", content_type), (b"Cache-Control", b"max-age=3600")], body
