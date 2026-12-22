/** JWT access tokens (HS256 pinned). Claims: sub, role, tv (token version). */
import { SignJWT, jwtVerify } from 'jose';

export interface TokenClaims {
  sub: string;
  role: 'fan' | 'admin';
  tv: number;
}

const ISSUER = 'krikbuzz';
const TTL = '7d';

export class TokenService {
  private key: Uint8Array;
  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  sign(claims: TokenClaims): Promise<string> {
    return new SignJWT({ role: claims.role, tv: claims.tv })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(TTL)
      .sign(this.key);
  }

  /** Returns the claims, or null for any invalid/expired/forged token. */
  async verify(token: string): Promise<TokenClaims | null> {
    try {
      // `algorithms` pinned: rejects alg=none and algorithm-confusion attacks.
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'], issuer: ISSUER });
      if (typeof payload.sub !== 'string') return null;
      const role = payload.role === 'admin' ? 'admin' : 'fan';
      return { sub: payload.sub, role, tv: Number(payload.tv ?? 0) };
    } catch {
      return null;
    }
  }
}
