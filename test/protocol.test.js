const assert = require('node:assert/strict');
const test = require('node:test');
const A = require('../src/protocol.js');

const mk = (opts) => { const m = new A.MockServo(opts); return [m, new A.Programmer(m, { delay: 0 })]; };

test('chunking matches original (59 + 36 bytes, report id 4)', async () => {
  const [m, p] = mk();
  await p.readServo();
  const reads = m.packets.filter((x) => x[1] === A.CMD.READ_PARAMS);
  assert.deepEqual(reads.map((x) => [x[0], (x[2] << 8) | x[3], x[4]]), [[4, 0, 59], [4, 59, 36]]);
});

test('decode mock servo', async () => {
  const [, p] = mk();
  const s = await p.readServo();
  assert.equal(s.family, 'AAS');
  assert.equal(s.version, 'V020105');
  assert.equal(s.name, 'AXON MAX');
  assert.equal(s.manufactured, '2023/6/12');
  assert.equal(s.settings.range, 255);
  assert.equal(s.settings.neutral, 0);
  assert.equal(s.settings.ppmRange, 0);
  assert.equal(s.settings.deadband, 0);
  assert.equal(s.settings.maxPower, 255);
  assert.equal(s.settings.damping, 200);
  assert.equal(s.settings.softStart, true);
  assert.equal(s.settings.overload, true);
  assert.equal(s.settings.olLevels[0].power, 80);
});

test('write with no changes leaves every byte identical', async () => {
  const [m, p] = mk();
  const before = Uint8Array.from(m.P);
  const s = await p.readServo();
  const r = await p.writeServo(JSON.parse(JSON.stringify(s.settings)));
  assert.deepEqual(Array.from(m.P), Array.from(before));
  assert.deepEqual(r.mismatch, []);
});

test('write changes the right bytes only', async () => {
  const [m, p] = mk();
  const before = Uint8Array.from(m.P);
  const s = (await p.readServo()).settings;
  Object.assign(s, { range: 180, neutral: -10, deadband: 2, maxPower: 200, damping: 450, ppmRange: 1, lostPPM: 2, softStart: false });
  await p.writeServo(s);
  const P = m.P;
  assert.equal(P[4], 180); assert.equal(P[5], 180);
  assert.equal(P[6], 118);
  assert.equal(P[0x0c], 0x30);
  assert.deepEqual([P[0x0f], P[0x11], P[0x12], P[0x13]], [180, 200, 200, 200]);
  for (const o of [0x0a, 0x27, 0x29, 0x2b]) assert.equal((P[o] << 8) | P[o + 1], 450);
  assert.deepEqual([P[0], P[1], P[2], P[3]], [0x32, 0x3e, 0x15, 0x88]);
  assert.equal(P[0x25] & 0x60, 0x60);
  assert.equal(P[0x25] & 0x10, 0);
  assert.equal(P[0x50], before[0x50], 'opaque bytes preserved');
  for (const i of [0x30,0x31,0x32,0x40,0x41,0x42,0x43,0x44,0x45,0x46,0x47]) assert.equal(P[i], before[i], "identity untouched");
  const again = await p.readServo();
  assert.equal(again.settings.range, 180);
  assert.equal(again.settings.neutral, -10);
  assert.equal(again.settings.deadband, 2);
  assert.equal(again.settings.ppmRange, 1);
  assert.equal(again.settings.lostPPM, 2);
});

test('inversion toggles bit 1 and flips bit 0, like the original', async () => {
  const [m, p] = mk();
  const f0 = m.P[0x25];
  const s = (await p.readServo()).settings;
  s.inversion = true; await p.writeServo(s);
  assert.equal(m.P[0x25], (f0 | 2) ^ 1);
  s.inversion = false; await p.writeServo(s);
  assert.equal(m.P[0x25], f0);
});

test('narrow band / SSR use fixed PPM windows', async () => {
  const [m, p] = mk();
  const s = (await p.readServo()).settings;
  s.narrowBand = true; await p.writeServo(s);
  assert.deepEqual(Array.from(m.P.subarray(0, 4)), [0x19, 0x1f, 0x0a, 0xc4]);
  assert.equal((await p.readServo()).settings.narrowBand, true);
  s.narrowBand = false; s.sanwaSSR = true; await p.writeServo(s);
  assert.deepEqual(Array.from(m.P.subarray(0, 4)), [0x0b, 0x3e, 0x03, 0x1c]);
});

test('overload levels round-trip and edits encode correctly', async () => {
  const [m, p] = mk();
  const s = (await p.readServo()).settings;
  s.olLevels[1].power = 50; s.olLevels[2].time = 4.08;
  await p.writeServo(s);
  assert.equal(m.P[0x37], 128);
  assert.equal(m.P[0x3a], 40);
  assert.equal(m.P[0x35], 204, 'untouched level kept');
  s.overload = false; await p.writeServo(s);
  assert.equal(m.P[0x25] & 0x80, 0);
});

test('UPL family', async () => {
  const [m, p] = mk({ family: 'UPL' });
  const s = await p.readServo();
  assert.equal(s.family, 'UPL');
  s.settings.maxPower = 150; s.settings.proPTL = 77;
  await p.writeServo(s.settings);
  assert.equal(m.P[0x12], 150); assert.equal(m.P[0x36], 77);
});

test('ANS family is read-only', async () => {
  const [, p] = mk({ family: 'ANS' });
  assert.equal((await p.readServo()).family, 'ANS');
  await assert.rejects(p.writeServo({}), /no writable/);
});

test('module init handshake', async () => {
  const [m, p] = mk({ moduleState: 0 });
  assert.equal(await p.initModule(), true);
  assert.ok(m.packets.some((x) => x[1] === 0x90 && ((x[2] << 8) | x[3]) === 0x100));
});

test('factory default', async () => {
  const [m, p] = mk();
  const s = (await p.readServo()).settings; s.range = 10; await p.writeServo(s);
  await p.factoryDefault();
  assert.equal((await p.readServo()).settings.range, 255);
});

test('rejected reads raise errors', async () => {
  const p = new A.Programmer({ exchange: async () => { const r = new Uint8Array(64); r[1] = 0; return r; } }, { delay: 0 });
  await assert.rejects(p.readServo(), /rejected/);
});

test('concurrent calls are serialised', async () => {
  const [m, p] = mk();
  await Promise.all([p.readServo(), p.readServo(), p.readServo()]);
  const seq = m.packets.map((x) => x[1]);
  assert.deepEqual(seq, Array(3).fill([0x8a, 0xcd, 0xcd]).flat());
});

test('restore raw backup', async () => {
  const [m, p] = mk();
  const backup = Uint8Array.from(m.P);
  const s = (await p.readServo()).settings; s.range = 5; s.damping = 600; await p.writeServo(s);
  await p.writeServo(null, { rawBlock: backup });
  assert.deepEqual(Array.from(m.P), Array.from(backup));
});

test('SAFETY: restore never copies non-writable bytes (calibration, identity)', async () => {
  const [m, p] = mk();
  const backup = Uint8Array.from(m.P);
  backup[0x50] = 0x11; backup[0x40] = 0x5a; backup[0x04] = 99; // foreign calibration + name + range
  await p.writeServo(null, { rawBlock: backup });
  assert.equal(m.P[0x50], 0x5a, 'calibration kept');
  assert.equal(m.P[0x40], 'A'.charCodeAt(0), 'name kept');
  assert.equal(m.P[0x04], 99, 'writable byte restored');
});

test('SAFETY: firmware / unknown commands can never be sent', async () => {
  const [m, p] = mk();
  for (const cmd of [0x80, 0x81, 0x82, 0x83, 0x00, 0xff]) {
    await assert.rejects(p._lock(() => p._packet(cmd, 0, 1)), /Blocked command/);
  }
  assert.equal(m.packets.length, 0, 'nothing reached the device');
});

test('SAFETY: refuses to write if a different servo was swapped in', async () => {
  const [m, p] = mk();
  const s = await p.readServo();
  const expect = { family: s.family, version: s.version, block: s.block };
  m.P[0x41] = 'Z'.charCodeAt(0); // different servo name
  const before = Uint8Array.from(m.P);
  s.settings.range = 10;
  await assert.rejects(p.writeServo(s.settings, { expect }), /different servo/);
  assert.deepEqual(Array.from(m.P), Array.from(before), 'nothing written');
  const [m2, p2] = mk();
  const s2 = await p2.readServo();
  m2.type = [3, 0x09, 0x01, 0x09]; // different firmware version
  await assert.rejects(p2.writeServo(s2.settings, { expect: { family: s2.family, version: s2.version, block: s2.block } }), /different servo/);
});

test('SAFETY: refuses blank/garbage blocks', async () => {
  const [m, p] = mk();
  const s = await p.readServo();
  m.P.fill(0xff);
  await assert.rejects(p.writeServo(s.settings), /Refusing to write/);
  assert.ok(m.P.every((b) => b === 0xff), 'nothing written');
});

test('SAFETY: unchanged settings send no write packet at all', async () => {
  const [m, p] = mk();
  const s = await p.readServo();
  m.packets.length = 0;
  await p.writeServo(s.settings);
  assert.equal(m.packets.filter((x) => x[1] === 0xcb).length, 0);
});

test('SAFETY: every write only changes whitelisted bytes (fuzz)', async () => {
  for (let k = 0; k < 300; k++) {
    const [m, p] = mk();
    const before = Uint8Array.from(m.P);
    const s = (await p.readServo()).settings;
    const r = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
    Object.assign(s, { range: r(-50, 400), neutral: r(-300, 300), deadband: r(-2, 9), maxPower: r(0, 400), damping: r(0, 900),
      ppmRange: r(-1, 5), lostPPM: r(-1, 5), inversion: !!r(0, 1), softStart: !!r(0, 1), overload: !!r(0, 1),
      narrowBand: !!r(0, 1), sanwaSSR: !!r(0, 1) });
    s.olLevels.forEach((lv) => { lv.power = r(-10, 200); lv.time = r(-5, 60); });
    await p.writeServo(s);
    for (let i = 0; i < A.PARAM_LEN; i++) if (!A.WRITABLE.AAS.has(i)) assert.equal(m.P[i], before[i], `byte 0x${i.toString(16)} changed`);
    const d = (await p.readServo()).settings;
    assert.ok(d.range >= 1 && d.range <= 255 && d.neutral >= -127 && d.neutral <= 127 && d.damping >= 50 && d.damping <= 600 && d.maxPower >= 100);
  }
});

test('softCheck passes on a normal block and flags odd ones', () => {
  const m = new A.MockServo();
  assert.deepEqual(A.softCheck('AAS', m.P), []);
  m.P[5] = 3; m.P[0x0c] = 0x07;
  assert.equal(A.softCheck('AAS', m.P).length, 2);
});

test('factory default refuses without a supported servo', async () => {
  const [m, p] = mk();
  m.present = false;
  await assert.rejects(p.factoryDefault(), /No supported servo/);
});

test('probe follows the Windows timer rules', async () => {
  const [m, p] = mk();
  assert.equal(await p.probe(), 'AAS');
  m.present = false;
  assert.equal(await p.probe(), null);
  m.present = true;
  const [, pu] = mk({ family: 'UPL' });
  assert.equal(await pu.probe(), 'UPL');
  const [, pa] = mk({ family: 'ANS' });
  assert.equal(await pa.probe(), null);
});

test('SAFETY: factory reset is refused for UPL servos', async () => {
  const [m, p] = mk({ family: 'UPL' });
  const before = Uint8Array.from(m.P);
  await assert.rejects(p.factoryDefault(), /isn't available for UPL/);
  assert.ok(!m.packets.some((x) => x[1] === A.CMD.FACTORY_DEFAULT), 'no factory packet sent');
  assert.deepEqual(Array.from(m.P), Array.from(before));
});

test('overload times show to 0.1 s like Windows, and unedited bytes are kept', async () => {
  const [m, p] = mk();
  m.P[0x36] = 50; m.P[0x38] = 80; m.P[0x3a] = 100;
  const s = (await p.readServo()).settings;
  assert.deepEqual(s.olLevels.map((l) => l.time), [5.1, 8.2, 10.2]);
  s.range = 200; await p.writeServo(s);
  assert.deepEqual([m.P[0x36], m.P[0x38], m.P[0x3a]], [50, 80, 100]);
  // Every raw byte still has its own displayed value.
  const seen = new Set();
  for (let b = 0; b < 256; b++) { m.P[0x36] = b; seen.add((await p.readServo()).settings.olLevels[0].time); }
  assert.equal(seen.size, 256);
});

/* ------------------------------------------------- AGF (identify type 0x33) */
const agf = (opts = {}) => mk({ family: 'AGF', ...opts });

test('AGF: identified, probed and decoded like the AGFRC tool shows it', async () => {
  const [m, p] = agf();
  assert.equal(await p.probe(), 'AGF');
  const s = await p.readServo();
  assert.equal(s.family, 'AGF');
  assert.equal(s.version, 'V320102');
  assert.equal(s.name, 'A81BHMW');
  assert.equal(s.manufactured, '2024/6/12');
  assert.equal(s.caps.otp, false);
  assert.equal(s.block.length, 0x2b);
  const reads = m.packets.filter((x) => x[1] === A.CMD.READ_PARAMS);
  assert.deepEqual(reads.map((x) => [(x[2] << 8) | x[3], x[4]]), [[0, 0x2b]], 'one 43-byte read, like the AGFRC tool');
  const g = s.settings;
  assert.deepEqual([g.rangeR, g.rangeL, g.neutral, g.damping, g.sensitivity, g.maxPower, g.softStart, g.lostPPM, g.signal, g.inversion],
    [130, 130, 0, 120, 25, 235, 8, 1, 0, false]);
  assert.deepEqual(g.olLevels.map((l) => [l.power, l.time]), [[79.2, 4], [45.1, 8], [32.2, 12]]);
  assert.equal(g.otp, undefined, 'no OTP/OCP on this firmware');
  assert.deepEqual(A.softCheck('AGF', s.block), []);
});

test('AGF: no-change write sends nothing and leaves every byte identical', async () => {
  const [m, p] = agf();
  const before = Uint8Array.from(m.P);
  const s = await p.readServo();
  const r = await p.writeServo(JSON.parse(JSON.stringify(s.settings)));
  assert.equal(m.writes.length, 0);
  assert.deepEqual(Array.from(m.P), Array.from(before));
  assert.deepEqual(r.mismatch, []);
});

test('AGF: edits land in the right bytes, and only 0x18 bytes are sent (like AGFRC)', async () => {
  const [m, p] = agf();
  const before = Uint8Array.from(m.P);
  const s = (await p.readServo()).settings;
  Object.assign(s, { rangeR: 200, rangeL: 90, neutral: -7, damping: 60, sensitivity: 40, maxPower: 128, softStart: 11, lostPPM: 2, inversion: true });
  s.olLevels[0].power = 50; s.olLevels[2].time = 6.0;
  await p.writeServo(s);
  assert.deepEqual(m.writes, [{ addr: 0, len: 0x18 }]);
  const P = m.P;
  assert.equal(P[0x09], 200); assert.equal(P[0x08], 90);
  assert.deepEqual([P[0x16], P[0x17]], [0xf9, 0xff], 'neutral is int16 little endian');
  assert.equal(P[0x01], 60); assert.equal(P[0x02], 40); assert.equal(P[0x06], 128);
  assert.equal(P[0x0a], 0xff, 'Level 11 is stored as 0xff');
  assert.equal(P[0x0c], 128); assert.equal(P[0x11], 78);
  assert.equal(P[0x0d], before[0x0d], 'untouched overload level kept');
  assert.equal(P[0x14] & 0x49, 0x49, 'go-neutral + inversion bits');
  for (let i = 0x18; i < 0x2b; i++) assert.equal(P[i], before[i], `byte 0x${i.toString(16)} untouched`);
  assert.equal(P[0x00], before[0x00]); assert.equal(P[0x07], before[0x07]);
  const again = (await p.readServo()).settings;
  assert.deepEqual([again.rangeR, again.rangeL, again.neutral, again.softStart, again.lostPPM, again.inversion], [200, 90, -7, 11, 2, true]);
  assert.equal(again.olLevels[0].power, 50.2);
  assert.equal(again.olLevels[2].time, 6.0);
});

test('AGF: lost-PPM and signal-mode bits follow the AGFRC encoder', async () => {
  const [m, p] = agf();
  const s = (await p.readServo()).settings;
  s.lostPPM = 0; await p.writeServo(s);
  assert.equal(m.P[0x14] & 0x48, 0);
  s.lostPPM = 1; await p.writeServo(s);
  assert.equal(m.P[0x14] & 0x48, 0x40);
  s.signal = 1; await p.writeServo(s); // FUTABA SR
  assert.equal(m.P[0x14] & 0x90, 0x10);
  s.signal = 2; await p.writeServo(s); // SANWA SR
  assert.equal(m.P[0x14] & 0x90, 0x80); assert.equal(m.P[0x12], 0xdc);
  s.signal = 3; await p.writeServo(s); // FUTABA UR
  assert.equal(m.P[0x14] & 0x90, 0x80); assert.equal(m.P[0x12], 0x8f);
  assert.equal((await p.readServo()).settings.signal, 3);
  s.signal = 0; await p.writeServo(s);
  assert.equal(m.P[0x14] & 0x90, 0);
  assert.equal((await p.readServo()).settings.signal, 0);
});

test('AGF: OTP/OCP only on firmware that has them, then 0x1c bytes are sent', async () => {
  const [m, p] = agf({ otp: true });
  const s = await p.readServo();
  assert.equal(s.caps.otp, true);
  assert.equal(s.settings.otp, 80); assert.equal(s.settings.ocp, 5);
  s.settings.otp = 70; s.settings.ocp = 7.5;
  await p.writeServo(s.settings);
  assert.deepEqual(m.writes, [{ addr: 0, len: 0x1c }]);
  assert.equal(m.P[0x18], 70); assert.equal(m.P[0x19], 75);
  // Without OTP firmware, OTP/OCP values in the settings are ignored.
  const [m2, p2] = agf();
  const before = Uint8Array.from(m2.P);
  const s2 = (await p2.readServo()).settings;
  Object.assign(s2, { otp: 99, ocp: 19 });
  await p2.writeServo(s2);
  assert.deepEqual(Array.from(m2.P), Array.from(before));
  assert.equal(A.agfHasOTP(0x52), true); assert.equal(A.agfHasOTP(0x61), true); assert.equal(A.agfHasOTP(0x32), false);
});

test('AGF SAFETY: factory reset is refused (greyed out in the AGFRC tool too)', async () => {
  const [m, p] = agf();
  await assert.rejects(p.factoryDefault(), /isn't available for AGF/);
  assert.ok(!m.packets.some((x) => x[1] === A.CMD.FACTORY_DEFAULT));
});

test('AGF SAFETY: restore never copies name, date or unknown bytes', async () => {
  const [m, p] = agf();
  const s = await p.readServo();
  const backup = Uint8Array.from(m.P);
  backup[0x22] = 0x5a; backup[0x1f] = 1; backup[0x1c] = 0; backup[0x00] = 0; backup[0x18] = 0x99; backup[0x09] = 77;
  const r = await p.writeServo(null, { rawBlock: backup, expect: { family: s.family, version: s.version, block: s.block } });
  assert.equal(m.P[0x22], 'A'.charCodeAt(0)); assert.equal(m.P[0x1f], 12);
  assert.equal(m.P[0x1c], 0x5a); assert.equal(m.P[0x00], 0x0c); assert.equal(m.P[0x18], 0x50);
  assert.equal(m.P[0x09], 77, 'writable byte restored');
  assert.deepEqual(r.mismatch, []);
  await assert.rejects(p.writeServo(null, { rawBlock: new Uint8Array(0x5f).fill(1) }), /wrong size/);
});

test('AGF SAFETY: refuses to write if a different servo or an Axon servo was swapped in', async () => {
  const [m, p] = agf();
  const s = await p.readServo();
  const expect = { family: s.family, version: s.version, block: s.block };
  m.P[0x23] = 'Z'.charCodeAt(0);
  const before = Uint8Array.from(m.P);
  s.settings.rangeR = 50;
  await assert.rejects(p.writeServo(s.settings, { expect }), /different servo/);
  assert.deepEqual(Array.from(m.P), Array.from(before));
  const [, pa] = mk();
  await assert.rejects(pa.writeServo(s.settings, { expect }), /different servo/);
});

test('AGF SAFETY: every write only changes whitelisted bytes (fuzz)', async () => {
  for (const otp of [false, true]) {
    for (let k = 0; k < 200; k++) {
      const [m, p] = agf({ otp });
      const before = Uint8Array.from(m.P);
      const s = await p.readServo();
      const g = s.settings;
      const r = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
      Object.assign(g, { rangeR: r(-50, 400), rangeL: r(-50, 400), neutral: r(-300, 300), damping: r(-5, 400), sensitivity: r(-5, 300),
        maxPower: r(-5, 400), softStart: r(-3, 20), lostPPM: r(-1, 5), signal: r(-1, 6), inversion: !!r(0, 1), otp: r(0, 300), ocp: r(-5, 50) / 2 });
      g.olLevels.forEach((lv) => { lv.power = r(-10, 200); lv.time = r(-5, 60); });
      await p.writeServo(g);
      const W = A.writableFor('AGF', s.caps);
      for (let i = 0; i < 0x2b; i++) if (!W.has(i)) assert.equal(m.P[i], before[i], `byte 0x${i.toString(16)} changed`);
      const d = (await p.readServo()).settings;
      assert.ok(d.rangeR >= 10 && d.rangeL >= 10 && d.neutral >= -25 && d.neutral <= 25 && d.damping >= 1 && d.maxPower >= 25
        && d.sensitivity >= 5 && d.sensitivity <= 100 && d.softStart >= 1 && d.softStart <= 11);
      d.olLevels.forEach((lv) => assert.ok(lv.time <= 18.1 && lv.power >= 0.3));
      if (otp) assert.ok(d.otp >= 50 && d.otp <= 100 && d.ocp >= 1 && d.ocp <= 20);
      assert.deepEqual(A.softCheck('AGF', m.P), []);
    }
  }
});

test('AGF: unknown signal pattern is preserved unless the user changes it', async () => {
  const [m, p] = agf();
  m.P[0x14] |= 0x80; m.P[0x12] = 0x11; // bit 7 with an unrecognised mode byte
  const s = await p.readServo();
  assert.equal(s.settings.signal, 0);
  assert.equal(A.softCheck('AGF', s.block).length, 1);
  s.settings.rangeR = 120;
  await p.writeServo(s.settings);
  assert.equal(m.P[0x14] & 0x80, 0x80); assert.equal(m.P[0x12], 0x11);
});

test('Axon types are still identified as before alongside AGF', async () => {
  const [, pu] = mk({ family: 'UPL' });
  assert.equal(await pu.probe(), 'UPL');
  const [m, p] = mk();
  m.type = [0x34, 0x32, 0x01, 0x02]; // unknown type
  assert.equal(await p.probe(), null);
  await assert.rejects(p.readServo(), /No supported servo detected \(identify 34 32 01 02\)/);
});

test('verify: a byte the servo changes itself after a write is not a failed write', async () => {
  const [m, p] = agf();
  m.onWrite = (P) => { P[0x2a] = (P[0x2a] + 1) & 0xff; }; // e.g. a checksum / counter the firmware updates
  const s = (await p.readServo()).settings;
  s.rangeR = 126;
  const r = await p.writeServo(s);
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual(r.selfChanged.map((d) => d.offset), [0x2a]);
  assert.equal(r.settings.rangeR, 126);
});

test('verify: a setting that does not read back as written is still reported', async () => {
  const [m, p] = agf();
  m.onWrite = (P) => { P[0x09] = 100; }; // servo refused Travel Range R
  const s = (await p.readServo()).settings;
  s.rangeR = 126;
  const r = await p.writeServo(s);
  assert.deepEqual(r.mismatch, [{ offset: 0x09, expected: 126, got: 100 }]);
  assert.deepEqual(r.selfChanged, []);
});
