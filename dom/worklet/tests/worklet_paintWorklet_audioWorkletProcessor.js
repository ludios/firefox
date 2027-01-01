/* global AudioWorkletProcessor */
let result;
try {
  result = `constructed ${new AudioWorkletProcessor()}`;
} catch (e) {
  result = String(e);
}
console.log('AudioWorkletProcessor in a paint worklet', result);
