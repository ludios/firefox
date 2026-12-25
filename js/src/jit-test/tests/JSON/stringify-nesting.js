// |jit-test| skip-if: !('oomTest' in this)

for (let depth = 1; depth < 45; depth++) {
  for (let kind = 0; kind < 3; kind++) {
    let value = 7;
    let json = "7";
    for (let i = 0; i < depth; i++) {
      if (kind == 0 || (kind == 2 && i % 2)) {
        value = [1, value, "z"];
        json = `[1,${json},"z"]`;
      } else {
        value = {a: 1, b: value, c: null};
        json = `{"a":1,"b":${json},"c":null}`;
      }
    }
    assertEq(JSON.stringify(value), json);
    assertEq(JSON.stringify([value, value]), `[${json},${json}]`);
  }
}

oomTest(() => JSON.stringify([[[[[[[[1]]]]]]]]));
