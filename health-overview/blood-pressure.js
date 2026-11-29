'use strict';

function shortFloat(bytes, offset) {
    const value = bytes.readUInt16LE(offset);
    if ([0x07fe, 0x07ff, 0x0800, 0x0801, 0x0802].indexOf(value) >= 0) return NaN;
    const mantissa = (value & 0xfff) << 20 >> 20;
    const exponent = value << 16 >> 28;
    return mantissa * Math.pow(10, exponent);
}

function parseMeasurement(hex) {
    if (typeof hex !== 'string' || !/^(?:[a-f0-9]{2}){7,19}$/i.test(hex)) return null;
    const bytes = Buffer.from(hex, 'hex');
    const flags = bytes[0];
    const length = 7 + (flags & 2 ? 7 : 0) + (flags & 4 ? 2 : 0) +
        (flags & 8 ? 1 : 0) + (flags & 16 ? 2 : 0);
    if ((flags & 0xe0) || bytes.length !== length) return null;

    const conversion = flags & 1 ? 7.50061683 : 1;
    const systolic = Math.round(shortFloat(bytes, 1) * conversion);
    const diastolic = Math.round(shortFloat(bytes, 3) * conversion);
    if (!Number.isFinite(systolic) || !Number.isFinite(diastolic) ||
        diastolic <= 0 || systolic <= diastolic) return null;
    return { systolic, diastolic };
}

module.exports = parseMeasurement;
