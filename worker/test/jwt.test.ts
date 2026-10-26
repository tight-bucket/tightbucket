import { describe, expect, it } from "vitest";
import { verifyJwt, type Jwk } from "../src/lib/jwt";
import { b64url, strToB64url, signToken, verifyToken, encryptString, decryptString } from "../src/lib/crypto";

async function es256() {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", kp.publicKey)) as Jwk;
  const sign = async (payload: object, kid = "k1") => {
    const h = strToB64url(JSON.stringify({ alg: "ES256", kid, typ: "JWT" }));
    const p = strToB64url(JSON.stringify(payload));
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, new TextEncoder().encode(`${h}.${p}`));
    return `${h}.${p}.${b64url(sig)}`;
  };
  return { jwk: { ...jwk, kid: "k1" }, sign };
}

describe("verifyJwt (Whop user token shape)", () => {
  const now = () => Math.floor(Date.now() / 1000);
  it("verifies iss/aud/exp and returns sub", async () => {
    const { jwk, sign } = await es256();
    const t = await sign({ sub: "user_1", iss: "urn:whopcom:exp-proxy", aud: "app_1", exp: now() + 60 });
    const p = await verifyJwt<{ sub: string }>(t, { keys: [jwk], alg: "ES256", issuer: "urn:whopcom:exp-proxy", audience: "app_1" });
    expect(p.sub).toBe("user_1");
  });
  it("rejects wrong audience, expired, wrong key, alg confusion", async () => {
    const { jwk, sign } = await es256();
    const other = await es256();
    const good = { sub: "u", iss: "urn:whopcom:exp-proxy", aud: "app_1", exp: now() + 60 };
    const o = { keys: [jwk], alg: "ES256" as const, issuer: "urn:whopcom:exp-proxy", audience: "app_1" };
    await expect(verifyJwt(await sign({ ...good, aud: "app_2" }), o)).rejects.toThrow(/audience/);
    await expect(verifyJwt(await sign({ ...good, exp: now() - 120 }), o)).rejects.toThrow(/Expired/);
    await expect(verifyJwt(await other.sign(good), o)).rejects.toThrow(/signature/);
    await expect(verifyJwt(await sign(good), { ...o, alg: "RS256" })).rejects.toThrow(/alg/);
  });
});

describe("signed tokens + encryption", () => {
  it("round-trips and rejects tampering/expiry", async () => {
    const t = await signToken("s3cret", { e: "a@b.com" }, 60);
    expect((await verifyToken<{ e: string }>("s3cret", t))?.e).toBe("a@b.com");
    expect(await verifyToken("other", t)).toBeNull();
    expect(await verifyToken("s3cret", t.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBeNull();
    expect(await verifyToken("s3cret", await signToken("s3cret", {}, -10))).toBeNull();
  });
  it("AES-GCM encrypts refresh tokens", async () => {
    const blob = await encryptString("k", "1//refresh-token");
    expect(blob).not.toContain("refresh");
    expect(await decryptString("k", blob)).toBe("1//refresh-token");
    await expect(decryptString("wrong", blob)).rejects.toBeTruthy();
  });
});
