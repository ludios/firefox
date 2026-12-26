// The first response is red and not cacheable, the later ones are blue and
// cacheable. With "?id=ID&count", returns the number of requests for ID.
function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  const id = params.get("id");
  const count = Number(getState(id));
  response.setHeader("Cache-Control", "no-cache", false);
  if (params.has("count")) {
    response.write(String(count));
    return;
  }
  setState(id, String(count + 1));
  response.setHeader("Content-Type", "text/css", false);
  if (count) {
    response.setHeader("Cache-Control", "max-age=10000", false);
    response.write("body { color: blue; }");
  } else {
    response.write("body { color: red; }");
  }
}
