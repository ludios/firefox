const PNG = atob(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
);

function handleRequest(request, response) {
  const [, id, list] = request.queryString.match(/^(\w+)(&list)?$/);
  const accepts = JSON.parse(getState(id) || "[]");
  if (list) {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");
    response.write(JSON.stringify(accepts));
    return;
  }

  accepts.push(request.getHeader("Accept"));
  setState(id, JSON.stringify(accepts));

  response.setHeader("Content-Type", "image/png");
  response.setHeader("Cache-Control", "max-age=10000");
  response.setHeader("Vary", "Accept");
  response.bodyOutputStream.write(PNG, PNG.length);
}
