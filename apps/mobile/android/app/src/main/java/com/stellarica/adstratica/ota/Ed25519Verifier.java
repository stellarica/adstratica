package com.stellarica.adstratica.ota;

import java.math.BigInteger;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Base64;

/**
 * Self-contained RFC 8032 Ed25519 signature + SHA-256 checksum verifier for Android API 26+.
 * Zero external Maven dependencies; fail-closed against unsigned, malformed, or non-canonical inputs.
 */
public final class Ed25519Verifier {

    private static final BigInteger P = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19));
    private static final BigInteger L = BigInteger.ONE
        .shiftLeft(252)
        .add(new BigInteger("27742317777372353535851937790883648493"));
    private static final BigInteger D = BigInteger.valueOf(-121665)
        .mod(P)
        .multiply(BigInteger.valueOf(121666).modInverse(P))
        .mod(P);
    private static final BigInteger TWO_D = D.shiftLeft(1).mod(P);
    private static final BigInteger SQRT_M1 = BigInteger.valueOf(2).modPow(
        P.subtract(BigInteger.ONE).divide(BigInteger.valueOf(4)),
        P
    );
    private static final BigInteger EXP_P_PLUS_3_DIV_8 = P
        .add(BigInteger.valueOf(3))
        .divide(BigInteger.valueOf(8));

    private static final byte[] SPKI_PREFIX = new byte[] {
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
    };

    private static final ExtPoint NEUTRAL = new ExtPoint(
        BigInteger.ZERO,
        BigInteger.ONE,
        BigInteger.ONE,
        BigInteger.ZERO
    );

    private static final ExtPoint BASE_POINT;

    static {
        BigInteger by = BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)).mod(P);
        BigInteger bx = recoverX(by, 0);
        if (bx == null) {
            throw new IllegalStateException("Failed to initialize Ed25519 base point");
        }
        BASE_POINT = new ExtPoint(bx, by, BigInteger.ONE, bx.multiply(by).mod(P));
    }

    private Ed25519Verifier() {}

    private static final class ExtPoint {
        final BigInteger x;
        final BigInteger y;
        final BigInteger z;
        final BigInteger t;

        ExtPoint(BigInteger x, BigInteger y, BigInteger z, BigInteger t) {
            this.x = x;
            this.y = y;
            this.z = z;
            this.t = t;
        }
    }

    private static BigInteger recoverX(BigInteger y, int signBit) {
        if (y.compareTo(P) >= 0) {
            return null;
        }
        BigInteger y2 = y.multiply(y).mod(P);
        BigInteger u = y2.subtract(BigInteger.ONE).mod(P);
        BigInteger v = D.multiply(y2).add(BigInteger.ONE).mod(P);
        BigInteger x2 = u.multiply(v.modInverse(P)).mod(P);

        BigInteger x = x2.modPow(EXP_P_PLUS_3_DIV_8, P);
        if (!x.multiply(x).mod(P).equals(x2)) {
            x = x.multiply(SQRT_M1).mod(P);
            if (!x.multiply(x).mod(P).equals(x2)) {
                return null;
            }
        }
        if (x.equals(BigInteger.ZERO) && signBit == 1) {
            return null;
        }
        int currentBit = x.testBit(0) ? 1 : 0;
        if (currentBit != signBit) {
            x = P.subtract(x);
        }
        return x;
    }

    private static ExtPoint decodePoint(byte[] encoded32) {
        if (encoded32 == null || encoded32.length != 32) {
            return null;
        }
        int signBit = (encoded32[31] >>> 7) & 1;
        byte[] be = new byte[32];
        for (int i = 0; i < 32; i++) {
            be[i] = encoded32[31 - i];
        }
        be[0] = (byte) (be[0] & 0x7f);
        BigInteger y = new BigInteger(1, be);
        BigInteger x = recoverX(y, signBit);
        if (x == null) {
            return null;
        }
        return new ExtPoint(x, y, BigInteger.ONE, x.multiply(y).mod(P));
    }

    private static ExtPoint addPoints(ExtPoint p1, ExtPoint p2) {
        BigInteger a = p1.y.subtract(p1.x).mod(P).multiply(p2.y.subtract(p2.x).mod(P)).mod(P);
        BigInteger b = p1.y.add(p1.x).mod(P).multiply(p2.y.add(p2.x).mod(P)).mod(P);
        BigInteger c = p1.t.multiply(TWO_D).mod(P).multiply(p2.t).mod(P);
        BigInteger d = p1.z.shiftLeft(1).mod(P).multiply(p2.z).mod(P);
        BigInteger e = b.subtract(a).mod(P);
        BigInteger f = d.subtract(c).mod(P);
        BigInteger g = d.add(c).mod(P);
        BigInteger h = b.add(a).mod(P);

        return new ExtPoint(
            e.multiply(f).mod(P),
            g.multiply(h).mod(P),
            f.multiply(g).mod(P),
            e.multiply(h).mod(P)
        );
    }

    private static ExtPoint scalarMult(ExtPoint point, BigInteger scalar) {
        ExtPoint acc = NEUTRAL;
        ExtPoint addend = point;
        for (int i = 0; i < scalar.bitLength(); i++) {
            if (scalar.testBit(i)) {
                acc = addPoints(acc, addend);
            }
            addend = addPoints(addend, addend);
        }
        return acc;
    }

    private static ExtPoint multBy8(ExtPoint p) {
        ExtPoint r = addPoints(p, p);
        r = addPoints(r, r);
        return addPoints(r, r);
    }

    private static boolean pointsEqual(ExtPoint p1, ExtPoint p2) {
        BigInteger xDiff = p1.x.multiply(p2.z).subtract(p2.x.multiply(p1.z)).mod(P);
        if (!xDiff.equals(BigInteger.ZERO)) {
            return false;
        }
        BigInteger yDiff = p1.y.multiply(p2.z).subtract(p2.y.multiply(p1.z)).mod(P);
        return yDiff.equals(BigInteger.ZERO);
    }

    private static BigInteger decodeLittleEndianUnsigned(byte[] leBytes) {
        byte[] be = new byte[leBytes.length];
        for (int i = 0; i < leBytes.length; i++) {
            be[i] = leBytes[leBytes.length - 1 - i];
        }
        return new BigInteger(1, be);
    }

    public static byte[] decodePublicKeyBase64(String publicKeyInput) {
        if (publicKeyInput == null) {
            return null;
        }
        String trimmed = publicKeyInput.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        try {
            String stdB64 = trimmed.replace('-', '+').replace('_', '/');
            byte[] decoded = Base64.getDecoder().decode(stdB64);
            if (decoded.length == 32) {
                return decoded;
            }
            if (decoded.length == 44) {
                for (int i = 0; i < SPKI_PREFIX.length; i++) {
                    if (decoded[i] != SPKI_PREFIX[i]) {
                        return null;
                    }
                }
                return Arrays.copyOfRange(decoded, 12, 44);
            }
            if (decoded.length == 42 && decoded[0] == 0x45 && decoded[1] == 0x64) {
                return Arrays.copyOfRange(decoded, 10, 42);
            }
            return null;
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }

    public static boolean verify(byte[] publicKey32, byte[] message, byte[] signature64) {
        if (
            publicKey32 == null ||
            publicKey32.length != 32 ||
            message == null ||
            signature64 == null ||
            signature64.length != 64
        ) {
            return false;
        }

        byte[] rBytes = Arrays.copyOfRange(signature64, 0, 32);
        byte[] sBytes = Arrays.copyOfRange(signature64, 32, 64);

        BigInteger s = decodeLittleEndianUnsigned(sBytes);
        if (s.compareTo(BigInteger.ZERO) < 0 || s.compareTo(L) >= 0) {
            return false;
        }

        ExtPoint aPoint = decodePoint(publicKey32);
        ExtPoint rPoint = decodePoint(rBytes);
        if (aPoint == null || rPoint == null) {
            return false;
        }

        final byte[] hash64;
        try {
            MessageDigest sha512 = MessageDigest.getInstance("SHA-512");
            sha512.update(rBytes);
            sha512.update(publicKey32);
            sha512.update(message);
            hash64 = sha512.digest();
        } catch (NoSuchAlgorithmException ex) {
            return false;
        }

        BigInteger k = decodeLittleEndianUnsigned(hash64).mod(L);

        // RFC 8032 Section 5.1.7 cofactor verification: [8][S]B == [8]R + [8][k]A
        ExtPoint lhs = multBy8(scalarMult(BASE_POINT, s));
        ExtPoint rhs = addPoints(multBy8(rPoint), multBy8(scalarMult(aPoint, k)));
        return pointsEqual(lhs, rhs);
    }

    public static boolean verifyBase64(String publicKeyBase64, byte[] message, String signatureBase64) {
        if (signatureBase64 == null || signatureBase64.trim().isEmpty()) {
            return false;
        }
        byte[] pub32 = decodePublicKeyBase64(publicKeyBase64);
        if (pub32 == null) {
            return false;
        }
        try {
            String stdSig = signatureBase64.trim().replace('-', '+').replace('_', '/');
            byte[] sig64 = Base64.getDecoder().decode(stdSig);
            return verify(pub32, message, sig64);
        } catch (IllegalArgumentException ex) {
            return false;
        }
    }

    public static String sha256Hex(byte[] data) throws NoSuchAlgorithmException {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(data);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : digest) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    public static boolean verifySha256Hex(byte[] data, String expectedHex) {
        if (data == null || expectedHex == null) {
            return false;
        }
        String clean = expectedHex.trim().toLowerCase();
        if (clean.length() != 64) {
            return false;
        }
        byte[] expected = new byte[32];
        for (int i = 0; i < 32; i++) {
            int hi = Character.digit(clean.charAt(i * 2), 16);
            int lo = Character.digit(clean.charAt(i * 2 + 1), 16);
            if (hi < 0 || lo < 0) {
                return false;
            }
            expected[i] = (byte) ((hi << 4) | lo);
        }
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] actual = md.digest(data);
            return MessageDigest.isEqual(actual, expected);
        } catch (NoSuchAlgorithmException ex) {
            return false;
        }
    }
}
