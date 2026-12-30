/** Pink noise (Paul Kellet's filter): the raw material of the room's reverb and of the rain. */
export function pinkNoise(length: number, random: () => number = Math.random): Float32Array<ArrayBuffer> {
  const out = new Float32Array(new ArrayBuffer(length * 4));
  const b = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < length; i++) {
    const w = random() * 2 - 1;
    b[0] = 0.99886 * b[0]! + w * 0.0555179;
    b[1] = 0.99332 * b[1]! + w * 0.0750759;
    b[2] = 0.969 * b[2]! + w * 0.153852;
    b[3] = 0.8665 * b[3]! + w * 0.3104856;
    b[4] = 0.55 * b[4]! + w * 0.5329522;
    b[5] = -0.7616 * b[5]! - w * 0.016898;
    out[i] = (b[0]! + b[1]! + b[2]! + b[3]! + b[4]! + b[5]! + b[6]! + w * 0.5362) * 0.11;
    b[6] = w * 0.115926;
  }
  return out;
}
