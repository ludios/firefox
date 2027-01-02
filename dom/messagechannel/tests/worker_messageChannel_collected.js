// The message has to be so large that garbage is collected while it's read.
const message = Array.from({ length: 200000 }, (_, i) => ({ i, s: "x" + i }));

function round(n, rounds) {
  const channel = new MessageChannel();
  // Only the cycle collector frees wrappers with such properties.
  channel.expando = channel.port1.expando = channel.port2.expando = 1;
  channel.port1.onmessage = () => {};
  channel.port2.postMessage(message);
  channel.port1.close();
  postMessage(n);
  if (n < rounds) {
    setTimeout(round, 30, n + 1, rounds);
  }
}

onmessage = e => round(1, e.data);
