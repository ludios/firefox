/**
 * Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/
 */

/* exported testSteps */

// A slice of a stored blob shares its stream, but storing the slice must store
// only its part of the data.
async function testSteps() {
  const name = this.window ? window.location.pathname : "Test";

  const request = indexedDB.open(name, 1);
  await expectingUpgrade(request);
  const db = request.result;
  db.createObjectStore("blobs");
  await expectingSuccess(request);

  let key = 0;
  async function storeAndRead(blob) {
    key++;
    await requestSucceeded(
      db.transaction("blobs", "readwrite").objectStore("blobs").put(blob, key)
    );
    const read = db.transaction("blobs").objectStore("blobs").get(key);
    await requestSucceeded(read);
    return read.result;
  }

  async function check(blob, text, description) {
    is(blob.size, text.length, `${description}: size`);
    ok((await blob.text()) === text, `${description}: text`);
  }

  for (const text of ["0123456789", "0123456789".repeat(20000)]) {
    info(`Blob of ${text.length} bytes`);
    const blob = await storeAndRead(new Blob([text]));
    await check(blob, text, "blob");
    await check(await storeAndRead(blob), text, "blob stored again");

    for (const [start, end] of [
      [2, 5],
      [0, 5],
      [2, text.length],
      [1, -1],
    ]) {
      await check(
        await storeAndRead(blob.slice(start, end)),
        text.slice(start, end),
        `slice(${start}, ${end})`
      );
    }

    const slice = blob.slice(2, 8);
    await check(
      await storeAndRead(slice.slice(1, 3)),
      text.slice(3, 5),
      "slice of a slice"
    );
    await check(
      await storeAndRead((await storeAndRead(slice)).slice(1, 3)),
      text.slice(3, 5),
      "slice of a stored slice"
    );

    const options = { type: "text/plain", lastModified: 1234 };
    let file = await storeAndRead(new File([slice], "slice.txt", options));
    for (const description of ["file", "file stored again"]) {
      is(file.name, "slice.txt", `${description}: name`);
      is(file.type, options.type, `${description}: type`);
      is(file.lastModified, options.lastModified, `${description}: time`);
      await check(file, text.slice(2, 8), description);
      file = await storeAndRead(file);
    }
  }

  db.close();
}
