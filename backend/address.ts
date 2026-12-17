const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** True only for base58 strings that decode to exactly 32 bytes (a Solana public key). */
export function isSolanaAddress(value: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  let n = 0n;
  for (const c of value) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  let bytes = 0;
  for (; n > 0n; n >>= 8n) bytes++;
  const leadingZeros = value.length - value.replace(/^1+/, '').length;
  return bytes + leadingZeros === 32;
}

export type ParsedInput = { kind: 'address'; address: string } | { kind: 'pair'; pair: string };

/**
 * Accepts a contract address or a DEX Screener link. Links carry a lower-cased pair
 * address, which base58 cannot decode, so they are resolved through the pairs endpoint.
 */
export function parseTokenInput(raw: string): ParsedInput {
  const input = raw.trim();
  if (isSolanaAddress(input)) return { kind: 'address', address: input };

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new Error('Enter a Solana contract address or a DEX Screener link.');
  }
  if (!/^(www\.)?dexscreener\.com$/i.test(url.hostname)) {
    throw new Error('Enter a Solana contract address or a DEX Screener link.');
  }
  const [chain, id] = url.pathname.split('/').filter(Boolean);
  if (chain?.toLowerCase() !== 'solana') throw new Error('Only Solana tokens are supported.');
  if (!id || !/^[0-9A-Za-z]{32,44}$/.test(id)) throw new Error('This DEX Screener link does not point to a token.');
  return { kind: 'pair', pair: id };
}
